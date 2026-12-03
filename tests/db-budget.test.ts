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
