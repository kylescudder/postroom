import type { Rule } from './rules'
import type { MailAccount } from './accounts'
import type { listRuns } from '../server/store'

export type Run = Awaited<ReturnType<typeof listRuns>>[number]
export type State = {
  rules: Rule[]
  runs: Run[]
  runCount: number
  accounts: MailAccount[]
  liveEnabled: boolean
  accountsAvailable: boolean
}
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
