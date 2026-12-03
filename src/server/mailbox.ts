import { ImapFlow } from 'imapflow'
import PostalMime, { addressParser } from 'postal-mime'
import { mailPlan } from './mail-plan'
import type { Mail, Rule } from '../lib/rules'
export interface Mailbox {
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
export function createImapClient(watch = false) {
  const required = ['IMAP_HOST', 'IMAP_USER', 'IMAP_PASSWORD'] as const
  for (const name of required)
    if (!process.env[name])
      throw new Error('Mailbox configuration is incomplete')
  return new ImapFlow({
    host: process.env.IMAP_HOST!,
    port: Number(process.env.IMAP_PORT || 993),
    secure: true,
    auth: { user: process.env.IMAP_USER!, pass: process.env.IMAP_PASSWORD! },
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
}
export function createMailbox(): Mailbox {
  const client = createImapClient()
  client.on('error', () => {})
  const validity = () =>
    client.mailbox ? client.mailbox.uidValidity.toString() : ''
  return {
    async open(destinations, live) {
      await client.connect()
      if (!client.capabilities.has('MOVE'))
        throw new Error('Mailbox requires MOVE support')
      const folders = new Set((await client.list()).map((f) => f.path))
      if (destinations.some((d) => !folders.has(d)))
        throw new Error('A destination folder is missing')
      await client.mailboxOpen('INBOX', { readOnly: !live })
    },
    async discover(rules) {
      const uidSet = new Set<number>()
      const plan = mailPlan(rules)
      for (const query of plan.queries) {
        const found = await client.search(query, { uid: true })
        if (!Array.isArray(found)) throw new Error('Mailbox search failed')
        found.forEach((uid) => uidSet.add(uid))
      }
      if (uidSet.size > Number(process.env.MAX_CANDIDATES || 2000))
        throw new Error(
          'Candidate limit exceeded; narrow the rules before retrying'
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
          throw new Error('Mailbox header retrieval failed')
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
