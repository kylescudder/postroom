import { test, expect } from 'bun:test'
import { writeFile, unlink } from 'node:fs/promises'

async function probe(env: Record<string, string>) {
  return Bun.spawn([process.execPath, 'server/health.ts'], {
    env: { ...process.env, SOURCE_REVISION: 'fixture', ...env },
    stdout: 'ignore',
    stderr: 'ignore'
  }).exited
}

test('worker probe rejects missing, stale, future and wrong revision heartbeats', async () => {
  try {
    await unlink('/tmp/postroom-worker.json').catch(() => {})
    expect(await probe({ POSTROOM_ROLE: 'worker' })).toBe(1)
    for (const state of [
      { at: Date.now() - 120000, revision: 'fixture' },
      { at: Date.now() + 120000, revision: 'fixture' },
      { at: Date.now(), revision: 'other' }
    ]) {
      await writeFile('/tmp/postroom-worker.json', JSON.stringify(state))
      expect(await probe({ POSTROOM_ROLE: 'worker' })).toBe(1)
    }
    await writeFile(
      '/tmp/postroom-worker.json',
      JSON.stringify({ at: Date.now(), revision: 'fixture' })
    )
    expect(await probe({ POSTROOM_ROLE: 'worker' })).toBe(0)
  } finally {
    await unlink('/tmp/postroom-worker.json').catch(() => {})
  }
})

test('web probe requires matching healthy revision', async () => {
  let state = { ok: true, revision: 'fixture' }
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => Response.json(state)
  })
  try {
    const env = { PORT: String(server.port), POSTROOM_ROLE: 'web' }
    expect(await probe(env)).toBe(0)
    state = { ok: true, revision: 'other' }
    expect(await probe(env)).toBe(1)
    state = { ok: false, revision: 'fixture' }
    expect(await probe(env)).toBe(1)
  } finally {
    server.stop(true)
  }
})
