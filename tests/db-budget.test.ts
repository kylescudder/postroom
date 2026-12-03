import { expect, test } from 'bun:test'
import { connectionBudget } from '../src/server/db-budget'

test('web, worker lock/work and sequential acceptance leave operator headroom', () => {
  const web = connectionBudget(undefined, '/app/server/index.ts')
  const worker = connectionBudget('worker', '/app/server/worker.ts')
  const acceptance = connectionBudget(undefined, '/app/server/accept.ts')
  expect(web).toBe(3)
  expect(worker).toBe(2)
  expect(acceptance).toBe(1)
  expect(web + worker + acceptance).toBe(6)
  expect(connectionBudget(undefined, 'server/worker.ts')).toBe(2)
  expect(connectionBudget(undefined, '/app/server/migrate.ts')).toBe(1)
  expect(connectionBudget('worker', '/app/server/accept.ts')).toBe(1)
})

test('runtime work and two operator connections fit an eight-connection role', async () => {
  if (
    !process.env.TEST_DATABASE_URL ||
    process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL
  )
    throw new Error('Use bun run test with a disposable database')
  const { default: postgres } = await import('postgres')
  const admin = postgres(process.env.TEST_DATABASE_URL, { max: 1 })
  const role = 'postroom_budget_test'
  const clients: ReturnType<typeof postgres>[] = []
  const held: Awaited<ReturnType<ReturnType<typeof postgres>['reserve']>>[] = []
  try {
    await admin.unsafe(`CREATE ROLE ${role} LOGIN CONNECTION LIMIT 8`)
    const url = new URL(process.env.TEST_DATABASE_URL)
    url.username = role
    for (const size of [
      connectionBudget(undefined, 'server/index.ts'),
      connectionBudget('worker', 'server/worker.ts'),
      connectionBudget(undefined, 'server/accept.ts'),
      2
    ]) {
      const client = postgres(url.toString(), { max: size, connect_timeout: 2 })
      clients.push(client)
      for (let i = 0; i < size; i++) held.push(await client.reserve())
    }
    expect(held).toHaveLength(8)
    for (const connection of held)
      expect((await connection`select current_user as name`)[0].name).toBe(role)
    expect(
      (
        await admin`select rolconnlimit from pg_roles where rolname = ${role}`
      )[0].rolconnlimit
    ).toBe(8)
  } finally {
    for (const connection of held) connection.release()
    await Promise.all(clients.map((client) => client.end({ timeout: 1 })))
    await admin.unsafe(`DROP ROLE IF EXISTS ${role}`)
    await admin.end()
  }
})
