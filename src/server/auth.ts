import '@tanstack/react-start/server-only'
import { db } from './db'
import { readEnv } from './env'
import { createPostroomAuth } from './auth-factory'
import { sendLinkEmail, sendLoginEmail } from './auth-email'
import { isVerifiedAdmin } from './auth-policy'

let instance: ReturnType<typeof createPostroomAuth> | undefined

export function getBetterAuth() {
  if (instance) return instance
  const env = readEnv()
  instance = createPostroomAuth(
    db,
    {
      baseURL: env.BETTER_AUTH_URL,
      secret: env.BETTER_AUTH_SECRET,
      adminEmails: env.AUTH_ALLOWED_EMAILS,
      dailyEmailLimit: env.AUTH_EMAIL_DAILY_LIMIT
    },
    (email, otp) =>
      sendLoginEmail(
        { apiKey: env.BREVO_API_KEY, from: env.AUTH_EMAIL_FROM },
        new URL(env.BETTER_AUTH_URL).origin,
        email,
        otp
      ),
    (email, kind, url) =>
      sendLinkEmail(
        { apiKey: env.BREVO_API_KEY, from: env.AUTH_EMAIL_FROM },
        new URL(env.BETTER_AUTH_URL).origin,
        email,
        kind,
        url
      )
  )
  return instance
}

// The signed-in admin for this request, or null. The session's email must be
// verified and still allowlisted, so removing an address revokes access at once.
export async function getAdmin(headers: Headers) {
  const session = await getBetterAuth().api.getSession({ headers })
  return isVerifiedAdmin(session?.user, readEnv().AUTH_ALLOWED_EMAILS)
    ? session!.user
    : null
}
