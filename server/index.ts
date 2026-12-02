import { join, resolve, sep } from 'node:path'
import { sql } from '../src/server/db'
const required = [
  'DATABASE_URL',
  'APP_ORIGIN',
  'CLERK_SECRET_KEY',
  'VITE_CLERK_PUBLISHABLE_KEY',
  'CLERK_ALLOWED_USER_IDS'
]
for (const name of required)
  if (!process.env[name]) throw new Error(`${name} is required`)
const directory = resolve(import.meta.dir, '../dist/client')
const entry = '../dist/server/server.js'
const { default: app } = (await import(entry)) as {
  default: { fetch: (r: Request) => Promise<Response> }
}
export default {
  hostname: process.env.HOST || '127.0.0.1',
  port: Number(process.env.PORT || 3016),
  async fetch(request: Request) {
    const url = new URL(request.url)
    let response: Response
    if (url.pathname === '/healthz') {
      try {
        await sql`select 1`
        response = Response.json({
          ok: true,
          revision: process.env.SOURCE_REVISION || 'development'
        })
      } catch {
        response = Response.json({ ok: false }, { status: 503 })
      }
    } else {
      let file: ReturnType<typeof Bun.file> | undefined
      if (request.method === 'GET' && url.pathname !== '/') {
        try {
          const path = resolve(
            join(directory, decodeURIComponent(url.pathname))
          )
          if (path.startsWith(directory + sep)) {
            const candidate = Bun.file(path)
            if (await candidate.exists()) file = candidate
          }
        } catch {
          /* Invalid paths are handled by the router. */
        }
      }
      response = file
        ? new Response(file, {
            headers: {
              'Cache-Control': url.pathname.startsWith('/assets/')
                ? 'public,max-age=31536000,immutable'
                : 'public,max-age=3600'
            }
          })
        : await app.fetch(request)
    }
    response.headers.set(
      'X-Postroom-Revision',
      process.env.SOURCE_REVISION || 'development'
    )
    response.headers.set('X-Content-Type-Options', 'nosniff')
    response.headers.set('Referrer-Policy', 'same-origin')
    if (!url.pathname.startsWith('/assets/'))
      response.headers.set('Cache-Control', 'no-store')
    return response
  }
}
