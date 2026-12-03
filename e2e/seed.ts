import {
  saveRule,
  queueRun,
  findUserByEmail,
  saveAccount,
  recordAccountCheck
} from '../src/server/store'
import { ruleInput } from '../src/lib/rules'
import { drainOne } from '../src/server/runner'
import { fixtureMailbox } from './mailbox'
import { sql } from '../src/server/db'
const user = await findUserByEmail(process.env.E2E_USERNAME!)
if (!user) throw new Error('Create the fixture user first')
// A fictional account: the fixture worker never connects to a real server.
const account = await saveAccount(
  {
    name: 'Studio mailbox',
    host: 'imap.example.test',
    username: 'studio@example.test',
    password: 'fixture-password-not-real'
  },
  user.id
)
await recordAccountCheck(user.id, account.id, account.revision, { ok: true })
await saveRule(
  ruleInput.parse({
    name: 'Studio receipts',
    kind: 'sender',
    value: 'receipts@example.test',
    destination: 'INBOX/Receipts/Studio',
    accountIds: [account.id],
    enabled: true,
    keepSubjects: ['security']
  }),
  user.id
)
await queueRun(user.id, 'dry_run', 'fixture preview')
await drainOne(fixtureMailbox)
await sql.end()
