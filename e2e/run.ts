import { mkdir } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { command, freePort, testDatabase } from '../scripts/test-db'
const database = await testDatabase()
let worker: ReturnType<typeof Bun.spawn> | undefined
try {
  const port = await freePort()
  const origin = `http://127.0.0.1:${port}`
  const env = {
    ...process.env,
    DATABASE_URL: database.url,
    APP_ORIGIN: origin,
    PORT: String(port),
    HOST: '127.0.0.1',
    BETTER_AUTH_URL: origin,
    BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
    BREVO_API_KEY: 'fixture-no-delivery',
    AUTH_EMAIL_FROM: 'postroom@example.test',
    AUTH_EMAIL_DAILY_LIMIT: '40',
    AUTH_ALLOWED_EMAILS: 'operator@example.test',
    E2E_USERNAME: 'operator@example.test',
    E2E_PASSWORD: randomBytes(24).toString('base64url'),
    E2E_OUTSIDER_USERNAME: 'former-member@example.test',
    E2E_OUTSIDER_PASSWORD: randomBytes(24).toString('base64url'),
    MAIL_MOVES_ENABLED: 'false',
    MAILBOX_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    SOURCE_REVISION: process.env.SOURCE_REVISION || 'working-tree'
  }
  await mkdir(process.env.E2E_ARTIFACT_DIR || 'artifacts/e2e', {
    recursive: true
  })
  await command(['bun', 'run', 'db:migrate'], env)
  await command(['bun', 'e2e/auth-fixture.ts'], env)
  await command(['bun', 'e2e/seed.ts'], env)
  await command(['bun', 'run', 'build'], env)
  worker = Bun.spawn(['bun', 'e2e/worker.ts'], {
    env,
    stdout: 'inherit',
    stderr: 'inherit'
  })
  if (process.argv.includes('--preview')) {
    // Disposable local preview using the same isolated fixtures, authentication and production build.
    await command(['bun', 'e2e/preview.ts'], env)
  } else
    await command(
      ['bun', 'x', 'playwright', 'test', ...process.argv.slice(2)],
      env
    )
} finally {
  worker?.kill()
  if (worker) await worker.exited
  await database.cleanup()
}
