import { expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { createInboxWatch } from '../src/server/inbox-watch'

class MailServer extends EventEmitter {
  closed = false
  async connect() {}
  async mailboxOpen(path: string, options: { readOnly: boolean }) {
    expect(path).toBe('INBOX')
    expect(options.readOnly).toBe(true)
  }
  close() {
    this.closed = true
    this.emit('close')
  }
}

test('new mail is grouped into one sweep without reacting to removals', async () => {
  let time = 0
  const server = new MailServer()
  const requests: number[] = []
  const watch = createInboxWatch({
    createClient: () => server,
    now: () => time,
    enqueue: async () => {
      requests.push(time)
    }
  })
  try {
    await watch.poll()
    await Bun.sleep(0)
    await watch.poll()
    expect(requests).toEqual([0]) // Startup catch-up.
    server.emit('exists', { count: 2, prevCount: 1 })
    time = 2000
    server.emit('exists', { count: 3, prevCount: 2 })
    await watch.poll()
    expect(requests).toEqual([0])
    time = 3000
    await watch.poll()
    expect(requests).toEqual([0, 3000])
    server.emit('exists', { count: 2, prevCount: 3 })
    time = 10000
    await watch.poll()
    expect(requests).toEqual([0, 3000])
  } finally {
    await watch.stop()
  }
  expect(server.closed).toBe(true)
})

test('reconnection and periodic catch-up cover missed mail and stop cancels retries', async () => {
  let time = 0
  const connections: MailServer[] = []
  const requests: number[] = []
  const warnings: string[] = []
  const watch = createInboxWatch({
    createClient: () => {
      const server = new MailServer()
      connections.push(server)
      return server
    },
    now: () => time,
    warn: (message) => warnings.push(message),
    enqueue: async () => {
      requests.push(time)
    }
  })
  await watch.poll()
  await Bun.sleep(0)
  await watch.poll()
  connections[0].emit('error', new Error('secret password'))
  expect(connections[0].closed).toBe(true)
  time = 999
  await watch.poll()
  expect(connections).toHaveLength(1)
  time = 1000
  await watch.poll()
  await Bun.sleep(0)
  await watch.poll()
  expect(connections).toHaveLength(2)
  expect(requests).toEqual([0, 1000])
  time = 901000
  await watch.poll()
  expect(requests).toEqual([0, 1000, 901000])
  expect(warnings.join()).not.toContain('secret')
  await watch.stop()
  time += 1000000
  await watch.poll()
  expect(connections).toHaveLength(2)
  expect(requests).toHaveLength(3)
})

test('failed enqueue retries and preserves arrivals during enqueue', async () => {
  let time = 0
  let attempts = 0
  const server = new MailServer()
  const watch = createInboxWatch({
    createClient: () => server,
    now: () => time,
    warn: () => {},
    enqueue: async () => {
      attempts++
      if (attempts === 1) throw new Error('database temporarily down')
      if (attempts === 2) server.emit('exists', { count: 2, prevCount: 1 })
    }
  })
  try {
    await watch.poll()
    await Bun.sleep(0)
    await watch.poll()
    expect(attempts).toBe(1)
    time = 29999
    await watch.poll()
    expect(attempts).toBe(1)
    time = 30000
    await watch.poll()
    expect(attempts).toBe(2)
    time = 33000
    await watch.poll()
    expect(attempts).toBe(3)
  } finally {
    await watch.stop()
  }
})

test('a slow connection does not block polling and shutdown closes it', async () => {
  let finish!: () => void
  const connected = new Promise<void>((resolve) => {
    finish = resolve
  })
  const server = new MailServer()
  server.connect = () => connected
  let requests = 0
  const watch = createInboxWatch({
    createClient: () => server,
    enqueue: async () => {
      requests++
    }
  })
  await watch.poll()
  const stopping = watch.stop()
  expect(server.closed).toBe(true)
  finish()
  await stopping
  await watch.poll()
  expect(requests).toBe(0)
})

test('failed connections retry with backoff while periodic catch-up remains available', async () => {
  let time = 0
  let connections = 0
  let requests = 0
  const watch = createInboxWatch({
    now: () => time,
    createClient: () => {
      connections++
      const server = new MailServer()
      server.connect = async () => {
        throw new Error('provider unavailable')
      }
      return server
    },
    enqueue: async () => {
      requests++
    },
    warn: () => {}
  })
  try {
    await watch.poll()
    await Bun.sleep(0)
    time = 1000
    await watch.poll()
    await Bun.sleep(0)
    expect(connections).toBe(2)
    time = 2000
    await watch.poll()
    expect(connections).toBe(2)
    time = 3000
    await watch.poll()
    await Bun.sleep(0)
    expect(connections).toBe(3)
    time = 900000
    await watch.poll()
    expect(requests).toBe(1)
  } finally {
    await watch.stop()
  }
})
