import { expect, test } from 'bun:test'
import { createAccountWatchers } from '../src/server/account-watch'
import type { MailboxConfig } from '../src/server/mailbox'

function harness() {
  let time = 0
  let accounts = [
    { id: 'a', revision: 1 },
    { id: 'b', revision: 1 }
  ]
  const created: { id: string; config: MailboxConfig; stopped: boolean }[] = []
  const reports: string[] = []
  const queued: string[] = []
  let unlock = true
  const watchers = createAccountWatchers({
    now: () => time,
    warn: () => {},
    list: async () => accounts,
    load: async (id) => {
      if (!unlock && id === 'b') throw new Error('key missing')
      return {
        config: {
          host: id + '.example.test',
          port: 993,
          username: id,
          password: 'secret-' + id
        }
      }
    },
    enqueue: async (id) => {
      queued.push(id)
    },
    report: async (id, status) => {
      reports.push(id + ':' + status)
    },
    createWatch: (config, id) => {
      const entry = { id, config, stopped: false }
      created.push(entry)
      return {
        connected: () => !entry.stopped && id === 'a',
        poll: async () => {},
        stop: async () => {
          entry.stopped = true
        }
      }
    }
  })
  return {
    watchers,
    created,
    reports,
    queued,
    setTime: (t: number) => (time = t),
    setAccounts: (next: typeof accounts) => (accounts = next),
    lock: () => (unlock = false),
    unlockAll: () => (unlock = true)
  }
}

test('each account gets its own listener with its own credentials', async () => {
  const h = harness()
  await h.watchers.poll()
  expect(h.created.map((c) => [c.id, c.config.username])).toEqual([
    ['a', 'a'],
    ['b', 'b']
  ])
  expect(h.reports).toEqual(['a:listening', 'b:retrying'])
  await h.watchers.poll()
  expect(h.created).toHaveLength(2)
  expect(h.reports).toHaveLength(2) // Unchanged status is not rewritten.
  h.setTime(300_000)
  await h.watchers.poll()
  expect(h.reports).toHaveLength(4) // Periodic freshness update.
  await h.watchers.stop()
  expect(h.created.every((c) => c.stopped)).toBe(true)
})

test('edited, removed and added accounts are picked up on refresh', async () => {
  const h = harness()
  await h.watchers.poll()
  h.setAccounts([
    { id: 'a', revision: 2 },
    { id: 'c', revision: 1 }
  ])
  h.setTime(29_999)
  await h.watchers.poll()
  expect(h.created).toHaveLength(2)
  h.setTime(30_000)
  await h.watchers.poll()
  expect(h.created.map((c) => [c.id, c.stopped])).toEqual([
    ['a', true],
    ['b', true],
    ['a', false],
    ['c', false]
  ])
  await h.watchers.stop()
})

test('an account that cannot be unlocked is retried without blocking others', async () => {
  const h = harness()
  h.lock()
  await h.watchers.poll()
  expect(h.created.map((c) => c.id)).toEqual(['a'])
  expect(h.reports).toContain('b:retrying')
  h.unlockAll()
  h.setTime(30_000)
  await h.watchers.poll()
  expect(h.created.map((c) => c.id)).toEqual(['a', 'b'])
  await h.watchers.stop()
})
