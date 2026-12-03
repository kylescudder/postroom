import { randomUUID } from 'node:crypto'
import { hashPassword } from 'better-auth/crypto'
import { db, sql } from '../src/server/db'
import { authUser, authAccount } from '../src/server/auth-schema'
const email = process.env.E2E_USERNAME!
const id = randomUUID()
await db
  .insert(authUser)
  .values({ id, name: 'Example Operator', email, emailVerified: true })
await db.insert(authAccount).values({
  id: randomUUID(),
  accountId: id,
  providerId: 'credential',
  userId: id,
  password: await hashPassword(process.env.E2E_PASSWORD!)
})
await sql.end()
