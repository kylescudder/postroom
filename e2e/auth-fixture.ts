import { randomUUID } from 'node:crypto'
import { hashPassword } from 'better-auth/crypto'
import { db, sql } from '../src/server/db'
import { authUser, authAccount } from '../src/server/auth-schema'
// The operator is allowlisted. The outsider is a verified account whose
// address is not on the allowlist, as after access is removed.
// The colleague is a second allowlisted user whose data must stay separate.
const users = [
  ['Example Operator', process.env.E2E_USERNAME!, process.env.E2E_PASSWORD!],
  [
    'Example Colleague',
    process.env.E2E_COLLEAGUE_USERNAME!,
    process.env.E2E_COLLEAGUE_PASSWORD!
  ],
  [
    'Former Member',
    process.env.E2E_OUTSIDER_USERNAME!,
    process.env.E2E_OUTSIDER_PASSWORD!
  ]
]
for (const [name, email, password] of users) {
  const id = randomUUID()
  await db.insert(authUser).values({ id, name, email, emailVerified: true })
  await db.insert(authAccount).values({
    id: randomUUID(),
    accountId: id,
    providerId: 'credential',
    userId: id,
    password: await hashPassword(password)
  })
}
await sql.end()
