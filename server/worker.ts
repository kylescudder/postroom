import { writeFile, rename, unlink } from 'node:fs/promises'
import { drainOne } from '../src/server/runner'
import { createInboxWatch } from '../src/server/inbox-watch'
import { queueMailboxRun, queueRun } from '../src/server/store'
import { sql } from '../src/server/db'
async function heartbeat() {
  await writeFile(
    '/tmp/postroom-worker.next',
    JSON.stringify({
      at: Date.now(),
      revision: process.env.SOURCE_REVISION
    })
  )
  await rename('/tmp/postroom-worker.next', '/tmp/postroom-worker.json')
}
let stopping = false
process.on('SIGTERM', () => {
  stopping = true
})
process.on('SIGINT', () => {
  stopping = true
})
const watch =
  process.env.MAIL_WATCH_ENABLED === 'true' &&
  !process.argv.includes('--once') &&
  !process.argv.includes('--schedule')
    ? createInboxWatch({ enqueue: queueMailboxRun })
    : undefined
try {
  if (process.argv.includes('--schedule'))
    await queueRun(
      process.argv.includes('--live') ? 'live' : 'dry_run',
      'schedule'
    )
  if (process.argv.includes('--once') || process.argv.includes('--schedule')) {
    while (await drainOne()) {
      /* Drain durable requests, serially. */
    }
  } else {
    while (!stopping) {
      await watch?.poll()
      await drainOne(undefined, heartbeat)
      await heartbeat()
      await Bun.sleep(2000)
    }
  }
} finally {
  await watch?.stop()
  await unlink('/tmp/postroom-worker.json').catch(() => {})
  await sql.end()
}
