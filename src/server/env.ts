import { z } from 'zod'

const origin = z
  .url()
  .refine((value) => {
    const url = new URL(value)
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash
    )
  })
  .transform((value) => new URL(value).origin)

export function readEnv(
  runtime: Record<string, string | undefined> = process.env
) {
  const result = z
    .object({
      APP_ORIGIN: origin,
      BETTER_AUTH_URL: origin,
      BETTER_AUTH_SECRET: z.string().min(32),
      BREVO_API_KEY: z.string().min(1),
      AUTH_EMAIL_FROM: z.email(),
      AUTH_EMAIL_DAILY_LIMIT: z.coerce
        .number()
        .int()
        .min(1)
        .max(300)
        .default(40),
      AUTH_ALLOWED_EMAILS: z
        .string()
        .transform((value) =>
          value
            .split(',')
            .map((v) => v.trim().toLowerCase())
            .filter(Boolean)
        )
        .pipe(z.array(z.email())),
      NODE_ENV: z
        .enum(['development', 'test', 'production'])
        .default('development')
    })
    .safeParse(runtime)
  if (!result.success)
    throw new Error(
      'Invalid environment variables: ' +
        [
          ...new Set(result.error.issues.map((issue) => issue.path.join('.')))
        ].join(', ')
    )
  const env = result.data
  if (
    env.APP_ORIGIN !== env.BETTER_AUTH_URL ||
    (env.NODE_ENV === 'production' && !env.APP_ORIGIN.startsWith('https://'))
  )
    throw new Error(
      'Invalid environment variables: APP_ORIGIN, BETTER_AUTH_URL'
    )
  return env
}
