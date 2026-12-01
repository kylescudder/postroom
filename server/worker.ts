import { drainOne } from '../src/server/runner'
import { queueRun } from '../src/server/store'
import { sql } from '../src/server/db'
let stopping = false
process.on('SIGTERM', () => {
  stopping = true
})
process.on('SIGINT', () => {
  stopping = true
})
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
      await drainOne()
      await Bun.sleep(2000)
    }
  }
} finally {
  await sql.end()
}
