import { createInboxWatch } from './inbox-watch'
import { createImapClient, type MailboxConfig } from './mailbox'

type Watch = Pick<
  ReturnType<typeof createInboxWatch>,
  'poll' | 'stop' | 'connected'
>
type Listener = {
  revision: number
  watch?: Watch
  reported?: 'listening' | 'retrying'
  reportedAt: number
}

// One read-only INBOX listener per mail account. The account list is
// refreshed every 30 seconds, so added, edited and removed accounts are picked
// up without restarting the worker. Each listener queues runs only for its own
// account, using that account owner's rules.
export function createAccountWatchers({
  list,
  load,
  enqueue,
  report,
  createWatch = (config, accountId) =>
    createInboxWatch({
      createClient: () => createImapClient(config, true),
      enqueue: () => enqueue(accountId)
    }),
  now = Date.now,
  warn = (message: string) => console.warn(message)
}: {
  list: () => Promise<{ id: string; revision: number }[]>
  load: (accountId: string) => Promise<{ config: MailboxConfig } | undefined>
  enqueue: (accountId: string) => Promise<unknown>
  report: (
    accountId: string,
    status: 'listening' | 'retrying'
  ) => Promise<unknown>
  createWatch?: (config: MailboxConfig, accountId: string) => Watch
  now?: () => number
  warn?: (message: string) => void
}) {
  const listeners = new Map<string, Listener>()
  let refreshAt = 0
  let stopped = false

  async function refresh() {
    let accounts: { id: string; revision: number }[]
    try {
      accounts = await list()
    } catch {
      warn('Inbox listeners could not load mail accounts; retrying shortly.')
      return
    }
    const wanted = new Map(accounts.map((a) => [a.id, a.revision]))
    for (const [id, listener] of listeners)
      if (wanted.get(id) !== listener.revision) {
        listeners.delete(id)
        await listener.watch?.stop()
      }
    for (const [id, revision] of wanted) {
      const existing = listeners.get(id)
      // Accounts that could not be unlocked are retried on every refresh.
      if ((existing && existing.watch) || stopped) continue
      let watch: Watch | undefined
      try {
        const account = await load(id)
        if (account) watch = createWatch(account.config, id)
      } catch {
        warn('An inbox listener could not unlock its mail account.')
      }
      listeners.set(id, {
        revision,
        watch,
        reported: existing?.reported,
        reportedAt: existing?.reportedAt ?? 0
      })
    }
  }

  return {
    async poll() {
      if (stopped) return
      if (now() >= refreshAt) {
        refreshAt = now() + 30_000
        await refresh()
      }
      for (const [id, listener] of listeners) {
        await listener.watch?.poll()
        const status = listener.watch?.connected() ? 'listening' : 'retrying'
        // Write on change, and every five minutes so the site can show freshness.
        if (
          status !== listener.reported ||
          now() - listener.reportedAt >= 300_000
        ) {
          try {
            await report(id, status)
            listener.reported = status
            listener.reportedAt = now()
          } catch {
            /* Status is informational; the next cycle retries. */
          }
        }
      }
    },
    async stop() {
      stopped = true
      const all = [...listeners.values()]
      listeners.clear()
      await Promise.all(all.map((l) => l.watch?.stop()))
    }
  }
}
