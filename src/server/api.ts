import { getBetterAuth } from './auth'
import { readEnv } from './env'
import { isVerifiedAdmin } from './auth-policy'
import { runFilters } from '../lib/run-filters'
import { z } from 'zod'
import {
  listRules,
  listRuns,
  countRuns,
  runPageSize,
  saveRule,
  getRun,
  queueRun,
  history,
  listAccounts,
  saveAccount,
  deleteAccount,
  loadMailboxConfig,
  recordAccountCheck,
  PublicError,
  listFailures
} from './store'
import { listReviews, reviewMove } from './move-review'
import { mailboxKey } from './mail-secret'
import { checkMailbox, describeMailboxError } from './mailbox'

// Connection tests reach external servers, so each user gets a small budget.
const checks = new Map<string, number[]>()
function allowCheck(userId: string, now = Date.now()) {
  const recent = (checks.get(userId) || []).filter((t) => now - t < 60_000)
  if (recent.length >= 6) return false
  recent.push(now)
  checks.set(userId, recent)
  return true
}
async function testAccount(userId: string, id: string) {
  if (!allowCheck(userId))
    throw new PublicError(
      'Too many connection tests. Wait a minute and try again.',
      429
    )
  const account = await loadMailboxConfig(id, userId).catch(() => {
    throw new PublicError(
      'This account could not be unlocked. Re-enter its password.',
      409
    )
  })
  if (!account) throw new PublicError('Mail account not found', 404)
  try {
    await checkMailbox(account.config)
    return recordAccountCheck(userId, id, account.revision, { ok: true })
  } catch (error) {
    return recordAccountCheck(userId, id, account.revision, {
      ok: false,
      message: describeMailboxError(error)
    })
  }
}
export async function api(request: Request) {
  const headers = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  }
  try {
    const session = await getBetterAuth().api.getSession({
      headers: request.headers
    })
    if (!session)
      return Response.json(
        { error: 'Sign in to manage Postroom.' },
        { status: 401, headers }
      )
    if (!isVerifiedAdmin(session.user, readEnv().AUTH_ALLOWED_EMAILS))
      return Response.json(
        { error: 'This account does not have access to Postroom.' },
        { status: 403, headers }
      )
    if (
      !['GET', 'HEAD'].includes(request.method) &&
      request.headers.get('origin') !== process.env.APP_ORIGIN
    )
      return Response.json(
        { error: 'Request origin is not allowed.' },
        { status: 403, headers }
      )
    const url = new URL(request.url)
    const path = url.pathname.replace(/^\/api\//, '').split('/')
    const userId = session.user.id
    let result: unknown
    if (path[0] === 'state' && request.method === 'GET')
      result = {
        reviews: await listReviews(userId),
        failures: await listFailures(userId),
        rules: await listRules(userId),
        runs: await listRuns(userId, {}, 5),
        runCount: await countRuns(userId),
        accounts: await listAccounts(userId),
        liveEnabled: process.env.MAIL_MOVES_ENABLED === 'true',
        accountsAvailable: (() => {
          try {
            return !!mailboxKey()
          } catch {
            return false
          }
        })()
      }
    else if (
      path[0] === 'moves' &&
      path.length === 2 &&
      request.method === 'POST'
    ) {
      const { resolution } = z
        .strictObject({ resolution: z.enum(['owner_moved', 'owner_released']) })
        .parse(await request.json())
      result = await reviewMove(userId, z.uuid().parse(path[1]), resolution)
    } else if (
      path[0] === 'accounts' &&
      !path[1] &&
      request.method === 'POST'
    ) {
      const created = await saveAccount(await request.json(), userId)
      result = await testAccount(userId, created.id).catch(() => created)
    } else if (
      path[0] === 'accounts' &&
      path[1] &&
      !path[2] &&
      request.method === 'PATCH'
    ) {
      const body = await request.json()
      const saved = await saveAccount(
        body,
        userId,
        z.uuid().parse(path[1]),
        z.number().int().positive().parse(body.revision)
      )
      result =
        saved.checkStatus === 'unchecked'
          ? await testAccount(userId, saved.id).catch(() => saved)
          : saved
    } else if (
      path[0] === 'accounts' &&
      path[1] &&
      !path[2] &&
      request.method === 'DELETE'
    )
      result = await deleteAccount(userId, z.uuid().parse(path[1]))
    else if (
      path[0] === 'accounts' &&
      path[1] &&
      path[2] === 'test' &&
      request.method === 'POST'
    )
      result = await testAccount(userId, z.uuid().parse(path[1]))
    else if (
      path[0] === 'rules' &&
      path[1] &&
      path[2] === 'revisions' &&
      request.method === 'GET'
    )
      result = await history(userId, z.uuid().parse(path[1]))
    else if (
      path[0] === 'rules' &&
      ['POST', 'PATCH'].includes(request.method)
    ) {
      const body = await request.json()
      result = await saveRule(
        body,
        userId,
        path[1] ? z.uuid().parse(path[1]) : undefined,
        path[1] ? z.number().int().positive().parse(body.revision) : undefined
      )
    } else if (path[0] === 'runs' && !path[1] && request.method === 'GET') {
      const filters = runFilters.parse(Object.fromEntries(url.searchParams))
      const rows = await listRuns(userId, filters, runPageSize + 1)
      result = {
        runs: rows.slice(0, runPageSize),
        hasMore: rows.length > runPageSize
      }
    } else if (path[0] === 'runs' && path[1] && request.method === 'GET')
      result = await getRun(userId, z.uuid().parse(path[1]))
    else if (path[0] === 'runs' && request.method === 'POST') {
      const { mode, accountId } = z
        .object({
          mode: z.enum(['dry_run', 'live']),
          accountId: z.uuid().optional()
        })
        .parse(await request.json())
      result = await queueRun(userId, mode, 'manual', accountId)
    } else
      return Response.json({ error: 'Not found' }, { status: 404, headers })
    return Response.json(result, { headers })
  } catch (error) {
    if (error instanceof z.ZodError)
      return Response.json(
        { error: error.issues.map((i) => i.message).join('. ') },
        { status: 400, headers }
      )
    if (error instanceof PublicError)
      return Response.json(
        { error: error.message },
        { status: error.status, headers }
      )
    return Response.json(
      {
        error:
          'The request could not be completed. Try again or check service health.'
      },
      { status: 500, headers }
    )
  }
}
