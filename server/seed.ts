import { saveRule, listRules, findUserByEmail } from '../src/server/store'
import { ruleInput } from '../src/lib/rules'
import { sql } from '../src/server/db'
try {
  const email = process.argv[2] || process.env.SEED_USER_EMAIL
  const user = email ? await findUserByEmail(email) : undefined
  if (!user)
    console.log(
      'Pass the email of a signed-in user to add a fictional example rule; nothing added.'
    )
  else if (!(await listRules(user.id)).length) {
    await saveRule(
      ruleInput.parse({
        name: 'Example receipts',
        kind: 'sender',
        value: 'receipts@example.test',
        destination: 'INBOX/Receipts/Example',
        enabled: false
      }),
      user.id
    )
    console.log(
      'Added one paused fictional example. Replace it with your own rule before enabling.'
    )
  } else console.log('Rules already exist; nothing added.')
} finally {
  await sql.end()
}
