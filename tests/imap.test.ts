import { expect, test } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { evaluate } from '../src/server/evaluator'
import {
  checkMailbox,
  createImapClient,
  createMailbox,
  MailboxError,
  type MailboxConfig
} from '../src/server/mailbox'
import { createInboxWatch } from '../src/server/inbox-watch'
import { ruleInput, type Rule } from '../src/lib/rules'
test('TLS IMAP reads safely, uses UID MOVE and watches arrivals through read-only IDLE', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'postroom-imap-'))
  const saved = { ...process.env }
  let moved = false
  const commands: string[] = []
  let notify: ((count: number) => void) | undefined
  const raw =
    'From: Receipts <receipts@example.test>\r\nSubject: =?UTF-8?Q?Example_-__Monthly_Statement?=\r\nX-Routing-Class: monthly.report\r\nContent-Type: text/plain\r\nDate: Tue, 1 Dec 2026 10:00:00 +0000\r\n\r\n'
  const cert = dir + '/cert.pem',
    key = dir + '/key.pem'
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
  expect(await generated.exited).toBe(0)
  const server = Bun.listen<{ buffer: string; idleTag?: string }>({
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
          const command = line.slice(tag.length + 1)
          const verb = command.split(' ')[0].toUpperCase()
          commands.push(verb === 'LOGIN' ? 'LOGIN [redacted]' : command)
          if (verb === 'IDLE') {
            socket.data.idleTag = tag
            notify = (count) => {
              socket.write(`* ${count} EXISTS\r\n`)
            }
            socket.write('+ Waiting\r\n')
            continue
          }
          if (tag === 'DONE') {
            socket.write(socket.data.idleTag + ' OK IDLE completed\r\n')
            continue
          }
          let data = ''
          if (verb === 'CAPABILITY')
            data = '* CAPABILITY IMAP4rev1 MOVE UIDPLUS IDLE\r\n'
          else if (command === 'LIST "" ""')
            data = '* LIST (\\Noselect) "/" ""\r\n'
          else if (verb === 'LIST' || verb === 'LSUB')
            data = `* ${verb} (\\HasNoChildren) "/" "INBOX"\r\n* ${verb} (\\HasNoChildren) "/" "INBOX/Receipts"\r\n`
          else if (verb === 'SELECT' || verb === 'EXAMINE')
            data = `* FLAGS (\\Seen)\r\n* ${moved ? 0 : 1} EXISTS\r\n* OK [UIDVALIDITY 42] Stable\r\n* OK [UIDNEXT 2] Next\r\n`
          else if (verb === 'STATUS')
            data = '* STATUS "INBOX" (UIDVALIDITY 42)\r\n'
          else if (/^UID SEARCH/i.test(command))
            data = '* SEARCH' + (moved ? '' : ' 1') + '\r\n'
          else if (
            /^UID FETCH/i.test(command) &&
            /BODY\.PEEK\[TEXT\]/i.test(command)
          ) {
            const text = 'Routine monthly report.'
            socket.write(
              `* 1 FETCH (UID 1 BODY[TEXT]<0> {${Buffer.byteLength(text)}}\r\n${text})\r\n`
            )
          } else if (/^UID FETCH/i.test(command)) {
            const prefix = `* 1 FETCH (UID 1 BODY[HEADER.FIELDS (FROM SUBJECT DATE)] {${Buffer.byteLength(raw)}}\r\n`
            socket.write(prefix + raw.slice(0, 23))
            socket.write(raw.slice(23) + ')\r\n')
          } else if (/^UID MOVE/i.test(command)) {
            moved = true
            socket.write(tag + ' OK [COPYUID 42 1 99] Moved\r\n')
            continue
          } else if (verb === 'LOGOUT') data = '* BYE Closing\r\n'
          socket.write(data + tag + ' OK Completed\r\n')
        }
      },
      error() {}
    }
  })
  let mailbox: ReturnType<typeof createMailbox> | undefined
  let watch: ReturnType<typeof createInboxWatch> | undefined
  try {
    process.env.IMAP_ALLOW_PRIVATE_HOSTS = 'true'
    process.env.IMAP_CA_CERT = await readFile(cert, 'utf8')
    const config: MailboxConfig = {
      host: 'localhost',
      port: server.port,
      username: 'fixture',
      password: 'fixture'
    }
    await checkMailbox(config)
    const wrongSeparator = createMailbox(config)
    const missing = await wrongSeparator
      .open(['INBOX.Receipts', 'INBOX/Archive'], false)
      .catch((error) => error)
    await wrongSeparator.close()
    expect(missing).toBeInstanceOf(MailboxError)
    expect(missing.reason).toBe('missing_folder')
    expect(missing.message).toContain(
      'Destination folder "INBOX.Receipts" was not found. This mailbox names it "INBOX/Receipts"'
    )
    expect(missing.message).toContain(
      'Destination folder "INBOX/Archive" was not found in this mailbox. Create it or correct the rule\'s folder name (this server separates folders with "/").'
    )
    mailbox = createMailbox(config)
    await mailbox.open(['INBOX/Receipts'], true)
    const rule: Rule = {
      ...ruleInput.parse({
        name: 'Receipts',
        kind: 'conditions',
        match: {
          all: [
            { field: 'from', op: 'equals', value: 'receipts@example.test' },
            {
              field: 'header',
              header: 'X-Routing-Class',
              op: 'equals',
              value: 'monthly.report'
            },
            {
              field: 'snippet',
              op: 'contains',
              value: 'Routine monthly report'
            }
          ]
        },
        destination: 'INBOX/Receipts',
        enabled: true
      }),
      id: 'fixture',
      revision: 1,
      updatedAt: '2026-12-01'
    }
    const result = await mailbox.discover([rule])
    expect(result[0].subject).toBe('Example -  Monthly Statement')
    expect(result[0].from).toBe('receipts@example.test')
    expect(result[0].headers?.['subject']).toHaveLength(1)
    expect(result[0].headers?.['x-routing-class']).toEqual(['monthly.report'])
    expect(result[0].snippet).toBe('Routine monthly report.')
    expect(evaluate(result[0], [rule]).action).toBe('move')
    expect(
      commands.some((c) => /HEADER.FIELDS.*x-routing-class/i.test(c))
    ).toBe(true)
    expect(commands.some((c) => /BODY\.PEEK\[TEXT\]<0\.1500>/i.test(c))).toBe(
      true
    )
    expect(await mailbox.exists('1', '42')).toBe(true)
    expect(await mailbox.move('1', '42', 'INBOX/Receipts')).toEqual({
      destinationUid: '99',
      destinationUidValidity: '42'
    })
    expect(await mailbox.exists('1', '42')).toBe(false)
    expect(commands.some((c) => c.includes('BODY.PEEK'))).toBe(true)
    expect(
      commands.some((c) => /^(?:UID )?(?:STORE|COPY|EXPUNGE|CLOSE)/.test(c))
    ).toBe(false)
    await mailbox.close()
    const beforeWatch = commands.length
    let time = 0
    const requests: number[] = []
    watch = createInboxWatch({
      createClient: () => createImapClient(config, true),
      now: () => time,
      enqueue: async () => {
        requests.push(time)
      }
    })
    await watch.poll()
    const deadline = Date.now() + 5000
    while (!notify && Date.now() < deadline) await Bun.sleep(10)
    expect(notify).toBeDefined()
    await watch.poll()
    expect(requests).toEqual([0])
    notify!(1)
    await Bun.sleep(30)
    await watch.poll()
    expect(requests).toEqual([0])
    time = 3000
    await watch.poll()
    expect(requests).toEqual([0, 3000])
    const watchCommands = commands.slice(beforeWatch)
    expect(watchCommands).toContain('EXAMINE INBOX')
    expect(watchCommands).toContain('IDLE')
    expect(
      watchCommands.some((c) =>
        /^(?:UID )?(?:MOVE|STORE|COPY|EXPUNGE|SELECT)/.test(c)
      )
    ).toBe(false)
  } finally {
    await watch?.stop()
    await mailbox?.close()
    server.stop(true)
    for (const k of ['IMAP_ALLOW_PRIVATE_HOSTS', 'IMAP_CA_CERT']) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    await rm(dir, { recursive: true, force: true })
  }
}, 15000)
