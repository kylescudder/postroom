import { getBetterAuth } from './auth'
import { readEnv } from './env'
import { isVerifiedAdmin } from './auth-policy'
import { z } from 'zod'
import {
  listRules,
  listRuns,
  saveRule,
  getRun,
  queueRun,
  history,
  PublicError
} from './store'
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
    const path = new URL(request.url).pathname
      .replace(/^\/api\//, '')
      .split('/')
    let result: unknown
    if (path[0] === 'state' && request.method === 'GET')
      result = {
        rules: await listRules(),
        runs: await listRuns(),
        liveEnabled: process.env.MAIL_MOVES_ENABLED === 'true',
        mailboxConfigured: !!process.env.IMAP_HOST
      }
    else if (
      path[0] === 'rules' &&
      path[1] &&
      path[2] === 'revisions' &&
      request.method === 'GET'
    )
      result = await history(z.uuid().parse(path[1]))
    else if (
      path[0] === 'rules' &&
      ['POST', 'PATCH'].includes(request.method)
    ) {
      const body = await request.json()
      result = await saveRule(
        body,
        session.user.id,
        path[1] ? z.uuid().parse(path[1]) : undefined,
        path[1] ? z.number().int().positive().parse(body.revision) : undefined
      )
    } else if (path[0] === 'runs' && path[1] && request.method === 'GET')
      result = await getRun(z.uuid().parse(path[1]))
    else if (path[0] === 'runs' && request.method === 'POST') {
      const { mode } = z
        .object({ mode: z.enum(['dry_run', 'live']) })
        .parse(await request.json())
      result = await queueRun(mode, session.user.id)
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
