import {
  saveRule,
  queueRun,
  findUserByEmail,
  saveAccount,
  recordAccountCheck
} from '../src/server/store'
import { ruleInput } from '../src/lib/rules'
import { drainOne } from '../src/server/runner'
import { checkMailbox } from '../src/server/mailbox'
import { sql } from '../src/server/db'

// Accounts point at the loopback fixture mail server started by e2e/run.ts and
// are checked with the same adapter the web app uses.
async function connectedAccount(email: string, name: string) {
  const user = await findUserByEmail(email)
  if (!user) throw new Error('Create the fixture users first')
  const config = {
    host: 'localhost',
    port: Number(process.env.E2E_IMAP_PORT),
    username: process.env.E2E_IMAP_USERNAME!,
    password: process.env.E2E_IMAP_PASSWORD!
  }
  const account = await saveAccount({ name, ...config }, user.id)
  await checkMailbox(config)
  await recordAccountCheck(user.id, account.id, account.revision, { ok: true })
  return { user, account }
}

const { user, account } = await connectedAccount(
  process.env.E2E_USERNAME!,
  'Studio mailbox'
)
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
if (!(await drainOne())) throw new Error('The fixture preview did not run')
await connectedAccount(process.env.E2E_COLLEAGUE_USERNAME!, 'Colleague mailbox')
await sql.end()
