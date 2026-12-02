import { readFile } from 'node:fs/promises'

// No provider connection, mailbox action or rule read belongs in a health probe.
try {
  if (process.env.POSTROOM_ROLE === 'worker') {
    const state = JSON.parse(
      await readFile('/tmp/postroom-worker.json', 'utf8')
    )
    if (
      state.revision !== process.env.SOURCE_REVISION ||
      Date.now() - state.at > 60_000 ||
      state.at > Date.now()
    )
      throw new Error('stale worker')
  } else {
    const response = await fetch(
      `http://127.0.0.1:${process.env.PORT || 3016}/healthz`,
      {
        signal: AbortSignal.timeout(3000)
      }
    )
    const state = await response.json()
    if (
      !response.ok ||
      !state.ok ||
      state.revision !== process.env.SOURCE_REVISION
    )
      throw new Error('web unavailable')
  }
} catch {
  process.exit(1)
}
