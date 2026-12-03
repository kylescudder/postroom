import { assignUnownedRules, findUserByEmail } from '../src/server/store'
import { sql } from '../src/server/db'

// Rules created before per-user scoping have no owner and are hidden from
// everyone. Assign them, unchanged and still paused, to one signed-in user.
try {
  const email = process.argv[2]
  if (!email || email.startsWith('--'))
    throw new Error(
      'Usage: bun server/assign-rules.ts owner@example.com [--apply]'
    )
  const user = await findUserByEmail(email)
  if (!user) {
    console.error('No user with that email has signed in yet.')
    process.exitCode = 1
  } else {
    const apply = process.argv.includes('--apply')
    const count = await assignUnownedRules(user.id, apply)
    console.log(
      apply
        ? `Assigned ${count} unowned rules to that user.`
        : `${count} unowned rules would be assigned. Pass --apply to assign them.`
    )
  }
} catch (error) {
  console.error(
    error instanceof Error && error.message.startsWith('Usage')
      ? error.message
      : 'Assignment failed. Values are omitted from this log.'
  )
  process.exitCode = 1
} finally {
  await sql.end()
}
