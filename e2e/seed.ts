import { saveRule, queueRun } from '../src/server/store'
import { ruleInput } from '../src/lib/rules'
import { drainOne } from '../src/server/runner'
import { fixtureMailbox } from './mailbox'
import { sql } from '../src/server/db'
await saveRule(
  ruleInput.parse({
    name: 'Studio receipts',
    kind: 'sender',
    value: 'receipts@example.test',
    destination: 'INBOX/Receipts/Studio',
    enabled: true,
    keepSubjects: ['security']
  }),
  'fixture operator'
)
await queueRun('dry_run', 'fixture preview')
await drainOne(fixtureMailbox)
await sql.end()
