import { createHash } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { isIPv4 } from 'node:net'
import { ImapFlow } from 'imapflow'
import PostalMime, { addressParser } from 'postal-mime'
import { mailPlan } from './mail-plan'
import type { Mail, Rule } from '../lib/rules'
export type MoveReceipt = {
  destinationUid: string
  destinationUidValidity: string
}
export type MoveProof = Pick<
  Mail,
  'uid' | 'uidValidity' | 'subject' | 'date'
> & { destination: string; identity: string }

// Never persist raw Message-ID or sender headers. Weak identifiers require review.
export function mailIdentity(mail: Pick<Mail, 'headers' | 'from'>) {
  const ids = mail.headers?.['message-id']
  if (
    !mail.from ||
    ids?.length !== 1 ||
    !/^<[^<>\s@]+@[^<>\s@]+>$/.test(ids[0])
  )
    return null
  return createHash('sha256')
    .update(JSON.stringify([ids[0], mail.from]))
    .digest('hex')
}
export interface Mailbox {
  findMoved(proof: MoveProof): Promise<MoveReceipt | undefined>
  open(destinations: string[], live: boolean): Promise<void>
  discover(rules: Rule[]): Promise<Mail[]>
  exists(uid: string, validity: string): Promise<boolean>
  move(
    uid: string,
    validity: string,
    destination: string
  ): Promise<{ destinationUid?: string; destinationUidValidity?: string }>
  close(): Promise<void>
}
export type MailboxConfig = {
  host: string
  port: number
  username: string
  password: string
}

function parseV4(address: string) {
  const parts = address.split('.')
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p)))
    return undefined
  const octets = parts.map(Number)
  return octets.every((o) => o <= 255) ? octets : undefined
}
function publicV4([a, b, c]: number[]) {
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  )
}
function hextets(address: string) {
  let value = address.toLowerCase().split('%')[0]
  const tail = value.match(/(\d+\.\d+\.\d+\.\d+)$/)
  if (tail) {
    const v4 = parseV4(tail[1])
    if (!v4) return undefined
    value =
      value.slice(0, -tail[1].length) +
      ((v4[0] << 8) | v4[1]).toString(16) +
      ':' +
      ((v4[2] << 8) | v4[3]).toString(16)
  }
  const halves = value.split('::')
  if (halves.length > 2) return undefined
  const head = halves[0] ? halves[0].split(':') : []
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const fill = 8 - head.length - rest.length
  if (fill < 0 || (halves.length === 1 && fill !== 0)) return undefined
  const all = [...head, ...Array(fill).fill('0'), ...rest]
  if (all.some((h) => !/^[0-9a-f]{1,4}$/.test(h))) return undefined
  return all.map((h) => parseInt(h, 16))
}
// Mail servers must be public internet hosts: never Herman, its containers or the LAN.
export function isPublicAddress(address: string) {
  const v4 = parseV4(address)
  if (v4) return publicV4(v4)
  const h = hextets(address)
  if (!h) return false
  const embedded = [h[6] >> 8, h[6] & 255, h[7] >> 8, h[7] & 255]
  if (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff)
    return publicV4(embedded)
  if (h[0] === 0x64 && h[1] === 0xff9b && h.slice(2, 6).every((x) => !x))
    return publicV4(embedded)
  return !(
    h.slice(0, 7).every((x) => x === 0) ||
    (h[0] & 0xfe00) === 0xfc00 ||
    (h[0] & 0xffc0) === 0xfe80 ||
    (h[0] & 0xffc0) === 0xfec0 ||
    (h[0] & 0xff00) === 0xff00 ||
    (h[0] === 0x2001 && h[1] === 0xdb8)
  )
}

export class MailboxError extends Error {
  constructor(
    readonly reason:
      | 'private_host'
      | 'dns'
      | 'move'
      | 'incomplete'
      | 'missing_folder'
      | 'candidate_limit'
      | 'search'
      | 'headers',
    message: string = reason
  ) {
    super(message)
  }
}

// Folder names belong to the account owner, so naming them in run history is safe.
// The server's own spelling is suggested when only the separator or case differs.
export function missingFolderMessage(
  missing: string[],
  folders: string[],
  delimiter?: string
) {
  return missing
    .slice(0, 3)
    .map((folder) => {
      const respelled = delimiter
        ? folder.split(/[/.]/).join(delimiter).toLowerCase()
        : undefined
      const match = folders.find(
        (f) =>
          f.toLowerCase() === folder.toLowerCase() ||
          f.toLowerCase() === respelled
      )
      if (match)
        return `Destination folder "${folder}" was not found. This mailbox names it "${match}"; use that in the rule.`
      return `Destination folder "${folder}" was not found in this mailbox. Create it or correct the rule's folder name${delimiter ? ` (this server separates folders with "${delimiter}")` : ''}.`
    })
    .join(' ')
}
export async function resolveMailHost(
  host: string,
  allowPrivate = process.env.IMAP_ALLOW_PRIVATE_HOSTS === 'true'
) {
  let found: { address: string }[]
  try {
    found = await lookup(host, { all: true, verbatim: true })
  } catch {
    throw new MailboxError('dns')
  }
  if (!found.length) throw new MailboxError('dns')
  // Every answer must be public, so a mixed DNS response cannot reach the LAN.
  if (!allowPrivate && found.some((a) => !isPublicAddress(a.address)))
    throw new MailboxError('private_host')
  return (found.find((a) => isIPv4(a.address)) || found[0]).address
}

export function createImapClient(config: MailboxConfig, watch = false) {
  if (!config.host || !config.username || !config.password)
    throw new MailboxError('incomplete')
  const client = new ImapFlow({
    host: config.host,
    // The certificate is always verified against the name the user entered,
    // even though the socket connects to the address checked below.
    servername: config.host,
    port: config.port || 993,
    secure: true,
    auth: { user: config.username, pass: config.password },
    logger: false,
    disableAutoIdle: !watch,
    ...(watch ? { maxIdleTime: 300_000, autoIdleDelay: 1000 } : {}),
    connectionTimeout: 15000,
    socketTimeout: watch ? 1_800_000 : 30000,
    tls: {
      rejectUnauthorized: true,
      ...(process.env.IMAP_CA_CERT ? { ca: process.env.IMAP_CA_CERT } : {})
    }
  })
  const connect = client.connect.bind(client)
  client.connect = async () => {
    ;(client as unknown as { host: string }).host = await resolveMailHost(
      config.host
    )
    return connect()
  }
  return client
}

// Static, credential-free explanations for the account page. Provider error
// text is never shown or stored because it can echo the login.
export function describeMailboxError(error: unknown) {
  const e = error as {
    reason?: string
    authenticationFailed?: boolean
    code?: string
    message?: string
  }
  if (e?.reason === 'private_host')
    return "This server resolves to a private or local network address. Use your provider's public IMAP server."
  if (e?.reason === 'dns') return 'The server name could not be found.'
  if (e?.reason === 'move')
    return 'This mailbox does not support IMAP MOVE, which Postroom needs to sort mail safely.'
  if (e?.reason === 'incomplete')
    return 'Enter the server, username and password.'
  if (e?.authenticationFailed)
    return 'The server rejected the username or password. Some providers need an app password.'
  const code = String(e?.code || '')
  if (/CERT|TLS|SSL|ALTNAME/i.test(code))
    return "The server's security certificate could not be verified."
  if (/TIMEDOUT|TIMEOUT/i.test(code))
    return 'The server did not respond in time. Check the server name and port.'
  return 'Could not connect to the mail server. Check the server name and port.'
}

// Read-only connection check used when an account is saved or tested.
export async function checkMailbox(config: MailboxConfig) {
  const client = createImapClient(config)
  client.on('error', () => {})
  try {
    await client.connect()
    if (!client.capabilities.has('MOVE')) throw new MailboxError('move')
    await client.mailboxOpen('INBOX', { readOnly: true })
  } finally {
    await client.logout().catch(() => client.close())
  }
}
export function createMailbox(config: MailboxConfig): Mailbox {
  const client = createImapClient(config)
  client.on('error', () => {})
  const validity = () =>
    client.mailbox ? client.mailbox.uidValidity.toString() : ''
  return {
    async findMoved(proof) {
      return findMoved(config, proof)
    },
    async open(destinations, live) {
      await client.connect()
      if (!client.capabilities.has('MOVE')) throw new MailboxError('move')
      const listed = await client.list()
      const folders = new Set(listed.map((f) => f.path))
      const missing = destinations.filter((d) => !folders.has(d))
      if (missing.length)
        throw new MailboxError(
          'missing_folder',
          missingFolderMessage(
            missing,
            [...folders],
            listed.find((f) => f.delimiter)?.delimiter
          )
        )
      await client.mailboxOpen('INBOX', { readOnly: !live })
    },
    async discover(rules) {
      const uidSet = new Set<number>()
      const plan = mailPlan(rules)
      for (const query of plan.queries) {
        const found = await client.search(query, { uid: true })
        if (!Array.isArray(found)) throw new MailboxError('search')
        found.forEach((uid) => uidSet.add(uid))
      }
      const limit = Number(process.env.MAX_CANDIDATES || 2000)
      if (uidSet.size > limit)
        throw new MailboxError(
          'candidate_limit',
          `${uidSet.size} messages matched the mail server search, more than the limit of ${limit}. Add an "Equals" or "Contains" sender or subject condition so the server can narrow the search.`
        )
      const result: Mail[] = []
      // Fetch bounded headers per message; never fetch a complete message body.
      for (const uid of uidSet) {
        const fetched = await client.fetchOne(
          uid,
          {
            uid: true,
            headers: plan.headers
          },
          { uid: true }
        )
        if (!fetched || fetched.uid !== uid || !fetched.headers)
          throw new MailboxError('headers')
        const parsed = await PostalMime.parse(fetched.headers)
        const header = (key: string) =>
          parsed.headers.find((h) => h.key === key)?.value
        let snippet: string | undefined
        if (
          plan.needsSnippet &&
          /^text\/plain(?:;|$)/i.test(header('content-type') || 'text/plain') &&
          /^(7bit|8bit|binary)$/i.test(
            header('content-transfer-encoding') || '7bit'
          )
        ) {
          const body = await client.fetchOne(
            uid,
            {
              uid: true,
              bodyParts: [{ key: 'TEXT', start: 0, maxLength: 1500 }]
            },
            { uid: true }
          )
          if (body && body.uid === uid)
            snippet =
              body.bodyParts?.get('text')?.toString() ||
              body.bodyParts?.get('TEXT')?.toString()
        }
        result.push({
          uid: String(uid),
          uidValidity: validity(),
          from: parsed.from?.address || '',
          subject: parsed.subject || '',
          date: header('date') || '',
          replyTo: parsed.replyTo?.[0]?.address,
          headers: parsed.headers.reduce<Record<string, string[]>>(
            (result, h) => {
              ;(result[h.key.toLowerCase()] ||= []).push(h.value)
              return result
            },
            {}
          ),
          snippet,
          malformed:
            addressParser(header('from') || '', { flatten: true }).length !==
              1 ||
            (parsed.replyTo?.length || 0) > 1 ||
            parsed.headers.filter((h) => h.key === 'reply-to').length > 1 ||
            parsed.headers.filter((h) => h.key === 'from').length !== 1 ||
            parsed.headers.filter((h) => h.key === 'subject').length !== 1 ||
            parsed.headers.filter((h) => h.key === 'date').length !== 1
        })
      }
      return result
    },
    async exists(uid, expected) {
      const status = await client.status('INBOX', { uidValidity: true })
      if (
        !status ||
        status.uidValidity?.toString() !== expected ||
        validity() !== expected
      )
        throw new Error('INBOX identity changed')
      const found = await client.search({ uid }, { uid: true })
      if (!Array.isArray(found))
        throw new Error('Mailbox presence check failed')
      return found.includes(Number(uid))
    },
    async move(uid, expected, destination) {
      if (validity() !== expected || !client.capabilities.has('MOVE'))
        throw new Error('Mailbox no longer permits safe moves')
      const result = await client.messageMove(uid, destination, { uid: true })
      if (!result) throw new Error('Move completion was not confirmed')
      return {
        destinationUid: result.uidMap?.get(Number(uid))?.toString(),
        destinationUidValidity: result.uidValidity?.toString()
      }
    },
    async close() {
      await client.logout().catch(() => client.close())
    }
  }
}

// Isolate recovery from the live socket. Never change the selected folder of
// the connection used for MOVE, even if a search fails or times out.
async function findMoved(
  config: MailboxConfig,
  proof: MoveProof
): Promise<MoveReceipt | undefined> {
  if (
    !/^[ -~]{1,128}$/.test(proof.date) ||
    !Number.isFinite(Date.parse(proof.date)) ||
    !/^[1-9]\d*$/.test(proof.uid) ||
    proof.destination.toUpperCase() === 'INBOX'
  )
    return
  const client = createImapClient(config)
  client.on('error', () => {})
  const timeout = setTimeout(() => client.close(), 10000)
  try {
    await client.connect()
    const inbox = await client.mailboxOpen('INBOX', { readOnly: true })
    if (inbox.uidValidity.toString() !== proof.uidValidity) return
    const source = await client.search({ uid: proof.uid }, { uid: true })
    if (!Array.isArray(source) || source.length) return

    // Date narrows the search. Compare the actual headers locally. If a
    // candidate disappears or the result is too broad we cannot prove uniqueness.
    async function matches() {
      const candidates = await client.search(
        { header: { Date: proof.date } },
        { uid: true }
      )
      if (!Array.isArray(candidates) || candidates.length > 20) return
      const found: number[] = []
      for (const uid of candidates) {
        const mail = await client.fetchOne(
          uid,
          { uid: true, headers: ['message-id', 'from', 'subject', 'date'] },
          { uid: true }
        )
        if (!mail || mail.uid !== uid || !mail.headers) return
        const parsed = await PostalMime.parse(mail.headers)
        const values = (key: string) =>
          parsed.headers.filter((h) => h.key === key).map((h) => h.value)
        const ids = values('message-id')
        const identity = mailIdentity({
          from: parsed.from?.address || '',
          headers: { 'message-id': ids }
        })
        if (identity !== proof.identity) continue
        if (
          values('from').length !== 1 ||
          values('subject').length !== 1 ||
          values('date').length !== 1 ||
          parsed.subject !== proof.subject ||
          values('date')[0] !== proof.date
        )
          return
        found.push(uid)
      }
      return found
    }
    if ((await matches())?.length !== 0) return
    const dest = await client.mailboxOpen(proof.destination, { readOnly: true })
    const found = await matches()
    if (found?.length !== 1 || !dest.uidValidity) return
    return {
      destinationUid: String(found[0]),
      destinationUidValidity: dest.uidValidity.toString()
    }
  } finally {
    clearTimeout(timeout)
    client.close()
  }
}
