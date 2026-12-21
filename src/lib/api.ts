import type { Rule } from './rules'
import type { MailAccount } from './accounts'
import type { listReviews } from '../server/move-review'
import type { listFailures, listRuns } from '../server/store'

export type Run = Awaited<ReturnType<typeof listRuns>>[number]
export type State = {
  reviews: Awaited<ReturnType<typeof listReviews>>
  failures: Awaited<ReturnType<typeof listFailures>>
  rules: Rule[]
  runs: Run[]
  runCount: number
  accounts: MailAccount[]
  liveEnabled: boolean
  accountsAvailable: boolean
}
// Everything the Problems page lists. A later successful sweep or connection
// check clears its own entry.
export const accountProblems = (state: State) =>
  state.accounts.filter((account) => account.checkStatus === 'failed')
export const problemCount = (state: State) =>
  state.reviews.length + state.failures.length + accountProblems(state).length
export class RequestError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
  }
}
export async function request<T>(
  path: string,
  method = 'GET',
  body?: unknown
): Promise<T> {
  const response = await fetch('/api/' + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined
  })
  const result = await response.json()
  if (!response.ok)
    throw new RequestError(
      result.error || 'The request failed.',
      response.status
    )
  return result as T
}
// Shared by the workspace and the app shell so both read one cached query.
export const stateQuery = {
  queryKey: ['state'],
  queryFn: () => request<State>('state'),
  refetchInterval: 5000
} as const
