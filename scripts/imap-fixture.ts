// A loopback IMAPS server that stands in for the user's mail provider. It
// speaks just enough IMAP for ImapFlow and Postroom's adapter: TLS with a
// throwaway certificate, LOGIN, LIST, SELECT/EXAMINE, STATUS, UID SEARCH,
// header and text FETCH, UID MOVE and IDLE. Every command is recorded, with
// the login redacted, so tests can prove what reached the "mailbox".
import { appendFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export type FixtureMessage = {
  uid: number
  /** Raw RFC 5322 header block, CRLF separated, ending with a blank line. */
  headers: string
  text?: string
}
export type ImapFixture = {
  port: number
  /** PEM certificate to trust through IMAP_CA_CERT. */
  ca: string
  addMessage: (folder: string, mail: FixtureMessage) => void
  commands: string[]
  stop: () => Promise<void>
}
type Connection = { buffer: string; idleTag?: string; selected?: string }

const unquote = (value: string) =>
  value.startsWith('"') ? value.slice(1, -1).replace(/\\(.)/g, '$1') : value

export function message(
  uid: number,
  fields: Record<string, string>,
  text?: string
): FixtureMessage {
  const headers =
    Object.entries(fields)
      .map(([k, v]) => `${k}: ${v}`)
      .join('\r\n') + '\r\n\r\n'
  return { uid, headers, text }
}

function requestedHeaders(raw: string, names: string[]) {
  const wanted = new Set(names.map((n) => n.toLowerCase()))
  const lines = raw.split('\r\n').filter(Boolean)
  return (
    lines
      .filter((line) =>
        wanted.has(line.slice(0, line.indexOf(':')).toLowerCase())
      )
      .join('\r\n') + '\r\n\r\n'
  )
}

export async function startImapFixture(options: {
  username: string
  password: string
  folders: string[]
  messages: FixtureMessage[]
  logFile?: string
}): Promise<ImapFixture> {
  const dir = await mkdtemp(join(tmpdir(), 'postroom-imap-'))
  const cert = join(dir, 'cert.pem')
  const key = join(dir, 'key.pem')
  const generated = Bun.spawn(
    [
      'openssl',
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost'
    ],
    { stdout: 'ignore', stderr: 'ignore' }
  )
  if ((await generated.exited) !== 0) {
    await rm(dir, { recursive: true, force: true })
    throw new Error('openssl could not create the fixture certificate')
  }
  const ca = await readFile(cert, 'utf8')
  const inbox = [...options.messages].sort((a, b) => a.uid - b.uid)
  const folders = new Map(
    options.folders.map((name) => [
      name,
      name === 'INBOX' ? inbox : ([] as FixtureMessage[])
    ])
  )
  const commands: string[] = []
  let nextUid = Math.max(100, ...inbox.map((m) => m.uid)) + 1
  const record = (command: string) => {
    commands.push(command)
    if (options.logFile) appendFileSync(options.logFile, command + '\n')
  }

  const server = Bun.listen<Connection>({
    hostname: '127.0.0.1',
    port: 0,
    tls: { cert: await readFile(cert), key: await readFile(key) },
    socket: {
      open(socket) {
        socket.data = { buffer: '' }
        socket.write(
          '* OK [CAPABILITY IMAP4rev1 MOVE UIDPLUS IDLE] Postroom fixture\r\n'
        )
      },
      data(socket, chunk) {
        socket.data.buffer += chunk.toString()
        let newline: number
        while ((newline = socket.data.buffer.indexOf('\r\n')) >= 0) {
          const line = socket.data.buffer.slice(0, newline)
          socket.data.buffer = socket.data.buffer.slice(newline + 2)
          const tag = line.split(' ')[0]
          if (tag === 'DONE') {
            record('DONE')
            socket.write(socket.data.idleTag + ' OK IDLE completed\r\n')
            continue
          }
          const command = line.slice(tag.length + 1)
          const verb = command.split(' ')[0].toUpperCase()
          record(verb === 'LOGIN' ? 'LOGIN [redacted]' : command)
          const done = (data = '') =>
            socket.write(data + tag + ' OK Completed\r\n')
          if (verb === 'IDLE') {
            socket.data.idleTag = tag
            socket.write('+ Waiting\r\n')
          } else if (verb === 'CAPABILITY') {
            done('* CAPABILITY IMAP4rev1 MOVE UIDPLUS IDLE\r\n')
          } else if (verb === 'LOGIN') {
            const args =
              command
                .slice(6)
                .match(/"(?:[^"\\]|\\.)*"|\S+/g)
                ?.map(unquote) || []
            if (args[0] === options.username && args[1] === options.password)
              done()
            else
              socket.write(
                tag + ' NO [AUTHENTICATIONFAILED] Invalid credentials\r\n'
              )
          } else if (command === 'LIST "" ""') {
            done('* LIST (\\Noselect) "/" ""\r\n')
          } else if (verb === 'LIST' || verb === 'LSUB') {
            done(
              options.folders
                .map((f) => `* ${verb} (\\HasNoChildren) "/" "${f}"\r\n`)
                .join('')
            )
          } else if (verb === 'SELECT' || verb === 'EXAMINE') {
            socket.data.selected = unquote(command.slice(verb.length + 1))
            done(
              `* FLAGS (\\Seen)\r\n* ${folders.get(socket.data.selected)?.length ?? 0} EXISTS\r\n* OK [UIDVALIDITY 42] Stable\r\n* OK [UIDNEXT ${nextUid}] Next\r\n`
            )
          } else if (verb === 'STATUS') {
            done('* STATUS "INBOX" (UIDVALIDITY 42)\r\n')
          } else if (/^UID SEARCH/i.test(command)) {
            // A superset is allowed: Postroom evaluates every candidate locally.
            const only = command.match(/\bUID (\d+)\s*$/i)
            const uids = (folders.get(socket.data.selected!) ?? [])
              .map((m) => m.uid)
              .filter((uid) => !only || uid === Number(only[1]))
            done('* SEARCH' + uids.map((u) => ' ' + u).join('') + '\r\n')
          } else if (/^UID FETCH/i.test(command)) {
            const uid = Number(command.split(' ')[2])
            const selected = folders.get(socket.data.selected!) ?? []
            const index = selected.findIndex((m) => m.uid === uid)
            const mail = selected[index]
            if (mail && /BODY\.PEEK\[TEXT\]/i.test(command)) {
              const text = mail.text || ''
              socket.write(
                `* ${index + 1} FETCH (UID ${uid} BODY[TEXT]<0> {${Buffer.byteLength(text)}}\r\n${text})\r\n`
              )
            } else if (mail) {
              const section = command.match(
                /BODY\.PEEK\[(HEADER\.FIELDS \(([^)]*)\))\]/i
              )
              const raw = section
                ? requestedHeaders(mail.headers, section[2].split(/\s+/))
                : mail.headers
              socket.write(
                `* ${index + 1} FETCH (UID ${uid} BODY[${section ? section[1] : 'HEADER'}] {${Buffer.byteLength(raw)}}\r\n${raw})\r\n`
              )
            }
            done()
          } else if (/^UID MOVE/i.test(command)) {
            const uid = Number(command.split(' ')[2])
            const index = inbox.findIndex((m) => m.uid === uid)
            const dest = unquote(command.split(' ').slice(3).join(' '))
            if (index >= 0)
              folders
                .get(dest)
                ?.push({ ...inbox.splice(index, 1)[0], uid: nextUid })
            socket.write(`${tag} OK [COPYUID 42 ${uid} ${nextUid++}] Moved\r\n`)
          } else if (verb === 'LOGOUT') {
            done('* BYE Closing\r\n')
          } else done()
        }
      },
      error() {}
    }
  })
  return {
    port: server.port,
    ca,
    commands,
    addMessage(folder, mail) {
      folders.get(folder)!.push(mail)
    },
    async stop() {
      server.stop(true)
      await rm(dir, { recursive: true, force: true })
    }
  }
}
