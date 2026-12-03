import { describeMailboxError, MailboxError } from './mailbox'

export class RunError extends Error {}

export type RunStage =
  | 'preparing the run'
  | 'opening the mailbox'
  | 'searching the inbox'
  | 'moving messages'
  | 'checking results'

// Errors whose text Postroom wrote itself and that name only the owner's own settings.
const ownMessages = new Set(['missing_folder', 'candidate_limit'])
const connectionCode =
  /CERT|TLS|SSL|ALTNAME|TIMEDOUT|TIMEOUT|ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH|NoConnection/i

// Run history text. Provider error messages are never used: they can echo the login.
export function describeRunFailure(error: unknown, stage: RunStage) {
  if (error instanceof RunError) return error.message
  if (error instanceof MailboxError) {
    if (ownMessages.has(error.reason)) return error.message
    if (error.reason === 'search')
      return 'The mail server rejected the search for these rules.'
    if (error.reason === 'headers')
      return 'The mail server did not return the message headers Postroom needs.'
    return describeMailboxError(error)
  }
  const e = error as { authenticationFailed?: boolean; code?: unknown }
  if (e?.authenticationFailed || connectionCode.test(String(e?.code || '')))
    return describeMailboxError(error)
  return `Run stopped unexpectedly while ${stage}. The worker log records the error type.`
}

const token = (value: unknown) =>
  typeof value === 'boolean' ||
  (typeof value === 'string' && /^[A-Za-z0-9_.-]{1,40}$/.test(value))
    ? String(value)
    : undefined

// Only allow-listed, credential-free fields: error class, Postroom's reason, the
// library's fixed codes and stack frame locations. Messages and server text are
// excluded because they can contain logins, folder names or mail content.
function describeForLog(error: unknown): string {
  if (!(error instanceof Error)) return `type=${typeof error}`
  const e = error as Error & Record<string, unknown>
  const fields: [string, string | undefined][] = [
    ['error', token(error.constructor.name) || 'Error'],
    ['reason', error instanceof MailboxError ? error.reason : undefined],
    ['code', token(e.code)],
    ['status', token(e.responseStatus)],
    ['serverCode', token(e.serverResponseCode)],
    ['authFailed', token(e.authenticationFailed)]
  ]
  const frames = (error.stack || '')
    .split('\n')
    .map((line) => line.trim())
    // Only real frame lines ending in file:line:column; a multi-line message cannot pass.
    .filter((line) => /^at [^\n]*:\d+:\d+\)?$/.test(line))
    .slice(0, 3)
    .map((line) => line.replace(/^at /, '').replace(/\s+/g, '_'))
  const parts = fields
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${v}`)
  if (frames.length) parts.push(`at=${frames.join('|')}`)
  if (error.cause !== undefined)
    parts.push(`cause=(${describeForLog(error.cause)})`)
  return parts.join(' ')
}

export function runFailureLog(
  runId: string | undefined,
  stage: RunStage,
  error: unknown
) {
  return `Run ${runId || 'unknown'} failed while ${stage}: ${describeForLog(error)}`
}
