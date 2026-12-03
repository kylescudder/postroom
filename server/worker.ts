import { writeFile, rename, unlink } from 'node:fs/promises'
import { drainOne } from '../src/server/runner'
import { createAccountWatchers } from '../src/server/account-watch'
import {
  listWatchedAccounts,
  loadMailboxConfig,
  queueMailboxRun,
  queueScheduledRuns,
  setListenerStatus
} from '../src/server/store'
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
    ? createAccountWatchers({
        list: listWatchedAccounts,
        load: (id) => loadMailboxConfig(id),
        enqueue: (id) => queueMailboxRun(id),
        report: setListenerStatus
      })
    : undefined
try {
  if (process.argv.includes('--schedule'))
    await queueScheduledRuns(
      process.argv.includes('--live') ? 'live' : 'dry_run'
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
