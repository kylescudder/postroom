import { saveRule, listRules } from '../src/server/store'
import { ruleInput } from '../src/lib/rules'
import { sql } from '../src/server/db'
try {
  if (!(await listRules()).length) {
    await saveRule(
      ruleInput.parse({
        name: 'Example receipts',
        kind: 'sender',
        value: 'receipts@example.test',
        destination: 'INBOX/Receipts/Example',
        enabled: false
      }),
      'fictional example'
    )
    console.log(
      'Added one paused fictional example. Replace it with your own rule before enabling.'
    )
  } else console.log('Rules already exist; nothing added.')
} finally {
  await sql.end()
}
