import { beforeEach, afterAll, expect, test } from 'bun:test'
import { createPostroomAuth } from '../src/server/auth-factory'
import { createProfileHandler } from '../src/server/profile-handler'
import { readEnv } from '../src/server/env'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from '../src/server/schema'
import {
  authAccount,
  authEmailLimit,
  authRateLimit,
  authUser,
  authVerification
} from '../src/server/auth-schema'
import { randomUUID } from 'node:crypto'
import { hashPassword } from 'better-auth/crypto'
import sharp from 'sharp'

if (
  !process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL
)
  throw new Error('Use bun run test with a disposable database')
// Own this pool so auth teardown cannot close another suite's database client.
const sql = postgres(process.env.TEST_DATABASE_URL, {
  max: 2,
  onnotice: () => {}
})
const db = drizzle(sql, { schema })

const origin = 'https://postroom.auth.test'
const emails = ['operator@example.test', 'other@example.test']
const settings = {
  baseURL: origin,
  secret: 'disposable-test-secret-32-characters-only',
  adminEmails: emails,
  dailyEmailLimit: 40
}
const codes: { email: string; code: string }[] = []
const links: { email: string; kind: string; url: string }[] = []
const auth = createPostroomAuth(
  db,
  settings,
  async (email, code) => {
    codes.push({ email, code })
  },
  async (email, kind, url) => {
    links.push({ email, kind, url })
  }
)
async function request(path: string, body?: unknown, cookie?: string) {
  return auth.handler(
    new Request(origin + '/api/auth' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Origin: origin,
        'Content-Type': 'application/json',
        ...(cookie ? { Cookie: cookie } : {})
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
  )
}
const cookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((entry) => entry.split(';')[0])
    .join('; ')
async function login(email = emails[0]) {
  await request('/email-otp/send-verification-otp', { email, type: 'sign-in' })
  const code = codes.findLast((entry) => entry.email === email)!.code
  const response = await request('/sign-in/email-otp', { email, otp: code })
  expect(response.status).toBe(200)
  return cookieOf(response)
}
async function clearBudgets() {
  await db.delete(authRateLimit)
  await db.delete(authEmailLimit)
}
beforeEach(async () => {
  await sql`truncate auth_user, auth_verification, auth_email_limit, auth_rate_limit cascade`
  codes.length = 0
  links.length = 0
})
afterAll(async () => {
  await sql.end()
})

test('allowlisted email codes create verified accounts, hash codes and refuse replay', async () => {
  await request('/email-otp/send-verification-otp', {
    email: emails[0],
    type: 'sign-in'
  })
  expect(codes).toHaveLength(1)
  const [stored] = await db.select().from(authVerification)
  expect(stored.value).not.toContain(codes[0].code)
  const response = await request('/sign-in/email-otp', {
    email: emails[0],
    otp: codes[0].code
  })
  expect(response.status).toBe(200)
  const session = await auth.api.getSession({
    headers: new Headers({ Cookie: cookieOf(response) })
  })
  expect(session?.user.emailVerified).toBe(true)
  expect(
    (
      await request('/sign-in/email-otp', {
        email: emails[0],
        otp: codes[0].code
      })
    ).status
  ).toBeGreaterThanOrEqual(400)
})

test('unlisted addresses and cooldown return generic success without sending or rotating', async () => {
  const first = await request('/email-otp/send-verification-otp', {
    email: emails[0],
    type: 'sign-in'
  })
  const [before] = await db.select().from(authVerification)
  const second = await request('/email-otp/send-verification-otp', {
    email: emails[0],
    type: 'sign-in'
  })
  const denied = await request('/email-otp/send-verification-otp', {
    email: 'visitor@example.test',
    type: 'sign-in'
  })
  expect(await first.json()).toEqual(await second.json())
  expect(await denied.json()).toEqual({ success: true })
  expect(codes).toHaveLength(1)
  expect((await db.select().from(authVerification))[0].value).toBe(before.value)
  expect(
    (
      await request('/sign-up/email', {
        email: 'visitor@example.test',
        name: 'Visitor',
        password: 'NotARealPassword123!'
      })
    ).status
  ).toBeGreaterThanOrEqual(400)
})

test('magic links and password reset tokens are single use, with real password sign-in', async () => {
  const email = emails[0]
  await request('/sign-in/magic-link', { email, callbackURL: '/' })
  const magic = links.find((entry) => entry.kind === 'magic-link')!.url
  const [verification] = await db.select().from(authVerification)
  expect(verification.identifier).not.toBe(
    new URL(magic).searchParams.get('token')
  )
  const first = await auth.handler(new Request(magic))
  expect(first.status).toBe(302)
  expect(
    (await auth.handler(new Request(magic))).headers.get('location')
  ).toContain('error=')
  await clearBudgets()
  await request('/request-password-reset', {
    email,
    redirectTo: '/auth/reset-password'
  })
  const reset = new URL(
    links.find((entry) => entry.kind === 'reset-password')!.url
  )
  const token = reset.pathname.split('/').at(-1)!
  const password = 'Disposable Password123!'
  expect(
    (await request('/reset-password', { token, newPassword: password })).status
  ).toBe(200)
  expect(
    (await request('/reset-password', { token, newPassword: password })).status
  ).toBeGreaterThanOrEqual(400)
  const signedIn = await request('/sign-in/email', { email, password })
  expect(signedIn.status).toBe(200)
  expect(
    await auth.api.getSession({
      headers: new Headers({ Cookie: cookieOf(signedIn) })
    })
  ).not.toBeNull()
})

test('emailed callbacks refuse off-site, normalized double-slash and control-character redirects', async () => {
  for (const target of [
    'https://evil.example/',
    '//evil.example/',
    '/.//evil.example/',
    '/\t/evil.example',
    '/\\evil.example'
  ]) {
    await clearBudgets()
    expect(
      (
        await request('/sign-in/magic-link', {
          email: emails[0],
          callbackURL: target
        })
      ).status
    ).toBe(403)
    expect(
      (
        await request('/request-password-reset', {
          email: emails[0],
          redirectTo: target
        })
      ).status
    ).toBe(403)
  }
  expect(links).toHaveLength(0)
})

test('photos are private, processed, replaceable and removable; revoked/unverified users lose access', async () => {
  const cookie = await login()
  const handler = createProfileHandler(db, {
    origin,
    adminEmails: settings.adminEmails,
    getSession: (headers) => auth.api.getSession({ headers })
  })
  const profileRequest = (
    method = 'GET',
    body?: BodyInit,
    type = 'image/png',
    sessionCookie = cookie
  ) =>
    handler(
      new Request(origin + '/api/profile/avatar', {
        method,
        headers: {
          Origin: origin,
          Cookie: sessionCookie,
          'Content-Type': type
        },
        body
      })
    )
  expect((await profileRequest('GET', undefined, 'image/png', '')).status).toBe(
    401
  )
  expect((await profileRequest('PUT', 'not-an-image')).status).toBe(400)
  expect((await profileRequest('PUT', '<svg/>', 'image/svg+xml')).status).toBe(
    415
  )
  expect(
    (await profileRequest('PUT', new Uint8Array(2 * 1024 * 1024 + 1))).status
  ).toBe(413)
  const image = await sharp({
    create: { width: 400, height: 300, channels: 3, background: '#214f9b' }
  })
    .png()
    .withMetadata({ exif: { IFD0: { Artist: 'Private fixture author' } } })
    .toBuffer()
  const put = await profileRequest('PUT', image)
  expect(put.status).toBe(200)
  const version = (await put.json()).image
  const photo = await profileRequest()
  expect(photo.headers.get('cache-control')).toBe('no-store')
  const metadata = await sharp(
    Buffer.from(await photo.arrayBuffer())
  ).metadata()
  expect(metadata.width).toBe(256)
  expect(metadata.height).toBe(256)
  expect(metadata.exif).toBeUndefined()
  expect((await (await profileRequest('PUT', image)).json()).image).not.toBe(
    version
  )
  await clearBudgets()
  const otherCookie = await login(emails[1])
  expect(
    (await profileRequest('GET', undefined, 'image/png', otherCookie)).status
  ).toBe(404)
  const revoked = createProfileHandler(db, {
    origin,
    adminEmails: [],
    getSession: (headers) => auth.api.getSession({ headers })
  })
  expect(
    (
      await revoked(
        new Request(origin + '/api/profile', { headers: { Cookie: cookie } })
      )
    ).status
  ).toBe(403)
  await sql`update auth_user set email_verified = false where email = ${emails[0]}`
  expect((await profileRequest()).status).toBe(403)
  await sql`update auth_user set email_verified = true where email = ${emails[0]}`
  expect((await profileRequest('DELETE')).status).toBe(200)
  expect((await profileRequest()).status).toBe(404)
})

test('sign-in is refused, without starting a session, for removed or unverified addresses', async () => {
  const password = 'Disposable Password123!'
  async function credentialUser(email: string, emailVerified: boolean) {
    const id = randomUUID()
    await db
      .insert(authUser)
      .values({ id, name: 'Fixture', email, emailVerified })
    await db.insert(authAccount).values({
      id: randomUUID(),
      accountId: id,
      providerId: 'credential',
      userId: id,
      password: await hashPassword(password)
    })
    return id
  }
  const sessionsFor = async (userId: string) =>
    (await sql`select 1 from auth_session where user_id = ${userId}`).length
  const removed = await credentialUser('removed@example.test', true)
  const unverified = await credentialUser(emails[1], false)
  const operator = await credentialUser(emails[0], true)

  // A wrong password still gets the ordinary answer, so the refusal below
  // reveals nothing to someone who does not hold the credential.
  expect(
    (
      await request('/sign-in/email', {
        email: 'removed@example.test',
        password: 'not-the-password'
      })
    ).status
  ).toBe(401)
  // Better Auth refuses unverified passwords itself ("Email not verified");
  // the session hook is what stops the removed address.
  for (const [email, userId, message] of [
    ['removed@example.test', removed, 'This account does not have access.'],
    [emails[1], unverified, 'Email not verified']
  ] as const) {
    await clearBudgets()
    const refused = await request('/sign-in/email', { email, password })
    expect(refused.status).toBe(403)
    expect((await refused.json()).message).toBe(message)
    expect(cookieOf(refused)).not.toContain('session_token=')
    expect(await sessionsFor(userId)).toBe(0)
  }

  // Removing an address revokes sign-in for an account that used to work.
  await clearBudgets()
  expect(
    (await request('/sign-in/email', { email: emails[0], password })).status
  ).toBe(200)
  const revokedAuth = createPostroomAuth(
    db,
    { ...settings, adminEmails: [emails[1]] },
    async () => {},
    async () => {}
  )
  await clearBudgets()
  const revoked = await revokedAuth.handler(
    new Request(origin + '/api/auth/sign-in/email', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: emails[0], password })
    })
  )
  expect(revoked.status).toBe(403)
  expect(await sessionsFor(operator)).toBe(1)
})

test('passkey registration requires a fresh, verified allowlisted session', async () => {
  expect((await request('/passkey/generate-register-options')).status).toBe(401)
  const cookie = await login()
  expect(
    (await request('/passkey/generate-register-options', undefined, cookie))
      .status
  ).toBe(200)
  await sql`update auth_session set created_at = now() - interval '2 hours'`
  expect(
    (await request('/passkey/generate-register-options', undefined, cookie))
      .status
  ).toBe(403)
})

test('auth startup settings report names only, require matching origins and retain empty allowlist denial', () => {
  const env = {
    APP_ORIGIN: origin,
    BETTER_AUTH_URL: origin,
    BETTER_AUTH_SECRET: settings.secret,
    BREVO_API_KEY: 'fixture',
    AUTH_EMAIL_FROM: emails[0],
    AUTH_ALLOWED_EMAILS: ''
  }
  expect(readEnv(env).AUTH_ALLOWED_EMAILS).toEqual([])
  expect(() =>
    readEnv({ ...env, BETTER_AUTH_URL: 'https://evil.example' })
  ).toThrow('APP_ORIGIN, BETTER_AUTH_URL')
  expect(() => readEnv({ ...env, BETTER_AUTH_SECRET: 'sensitive' })).toThrow(
    'Invalid environment variables: BETTER_AUTH_SECRET'
  )
})
