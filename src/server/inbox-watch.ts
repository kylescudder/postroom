interface WatchClient {
  connect(): Promise<unknown>
  mailboxOpen(path: string, options: { readOnly: boolean }): Promise<unknown>
  close(): void
  on(
    event: 'exists',
    listener: (data: { count: number; prevCount: number }) => void
  ): unknown
  on(event: 'error' | 'close', listener: () => void): unknown
}

// The worker polls this alongside its durable queue. Network connection/reconnection
// never blocks queue progress or the worker heartbeat. Notifications never move mail.
export function createInboxWatch({
  enqueue,
  createClient,
  now = Date.now,
  warn = (message: string) => console.warn(message)
}: {
  enqueue: () => Promise<unknown>
  createClient: () => WatchClient
  now?: () => number
  warn?: (message: string) => void
}) {
  let stopped = false
  let client: WatchClient | undefined
  let connecting: Promise<void> | undefined
  let reconnectAt = 0
  let backoff = 1000
  let dueAt = Infinity
  let catchupAt = now() + 900_000
  let queueRetryAt = 0
  let open = false

  function connect() {
    try {
      const next = createClient()
      client = next
      const disconnected = () => {
        if (client !== next) return
        client = undefined
        open = false
        next.close()
        reconnectAt = now() + backoff
        backoff = Math.min(backoff * 2, 60_000)
        if (!stopped)
          warn('Inbox listener disconnected; reconnecting automatically.')
      }
      next.on('error', disconnected)
      next.on('close', disconnected)
      next.on('exists', ({ count, prevCount }) => {
        if (!stopped && client === next && count > prevCount)
          // A fixed window bounds latency even if mail keeps arriving.
          dueAt = Math.min(dueAt, now() + 3000)
      })
      connecting = (async () => {
        try {
          await next.connect()
          if (stopped || client !== next) return
          await next.mailboxOpen('INBOX', { readOnly: true })
          if (stopped || client !== next) return
          open = true
          backoff = 1000
          // Cover mail received before startup or while the connection was down.
          dueAt = now()
        } catch {
          disconnected()
        } finally {
          connecting = undefined
        }
      })()
    } catch {
      reconnectAt = now() + backoff
      backoff = Math.min(backoff * 2, 60_000)
      warn('Inbox listener could not connect; retrying automatically.')
    }
  }

  return {
    /** True while INBOX is open and receiving notifications. */
    connected: () => open && !!client,
    async poll() {
      if (stopped) return
      if (!client && !connecting && now() >= reconnectAt) connect()
      if (now() < queueRetryAt || now() < Math.min(dueAt, catchupAt)) return
      // Consume before awaiting: an arrival during enqueue must remain pending.
      dueAt = Infinity
      try {
        await enqueue()
        catchupAt = now() + 900_000
      } catch {
        dueAt = Math.min(dueAt, now())
        queueRetryAt = now() + 30_000
        warn('Inbox listener could not queue a run; retrying automatically.')
      }
    },
    async stop() {
      stopped = true
      open = false
      client?.close()
      await connecting
    }
  }
}
