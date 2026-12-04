import { mkdir, rm } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { command, freePort, testDatabase } from '../scripts/test-db'
import { message, startImapFixture } from '../scripts/imap-fixture'

const artifacts = process.env.E2E_ARTIFACT_DIR || 'artifacts/e2e'
const imapLog = artifacts + '/imap-commands.log'
await mkdir(artifacts, { recursive: true })
await rm(imapLog, { force: true })
const database = await testDatabase()
let worker: ReturnType<typeof Bun.spawn> | undefined
let imap: Awaited<ReturnType<typeof startImapFixture>> | undefined
try {
  // The mail provider is the only external service replaced: a loopback IMAPS
  // server. Postroom's own adapter, worker and account checks talk to it.
  const imapUser = 'fixture-mailbox@example.test'
  const imapPassword = randomBytes(18).toString('hex')
  imap = await startImapFixture({
    username: imapUser,
    password: imapPassword,
    logFile: imapLog,
    folders: [
      'INBOX',
      'INBOX/Receipts',
      'INBOX/Receipts/Studio',
      'INBOX/Receipts/Invoices',
      'INBOX/Deliveries'
    ],
    messages: [
      message(1001, {
        From: 'receipts@example.test',
        Subject: 'Your November studio receipt',
        Date: 'Mon, 30 Nov 2026 12:00:00 +0000',
        'X-Event-Type': 'receipt.ready'
      }),
      message(1002, {
        From: 'receipts@example.test',
        Subject: 'Your December studio receipt',
        Date: 'Tue, 1 Dec 2026 08:00:00 +0000',
        'X-Event-Type': 'receipt.ready'
      }),
      message(1003, {
        From: 'receipts@example.test',
        Subject: 'Security alert: new account sign-in',
        Date: 'Tue, 1 Dec 2026 09:00:00 +0000',
        'X-Event-Type': 'security.alert'
      }),
      message(1004, {
        From: 'events@new-service.example.test',
        Subject: 'Dispatch completed',
        Date: 'Tue, 1 Dec 2026 09:30:00 +0000',
        'X-Routing-Class': 'routine.delivery'
      })
    ]
  })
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
    AUTH_ALLOWED_EMAILS: 'operator@example.test,colleague@example.test',
    E2E_ARTIFACT_DIR: artifacts,
    E2E_USERNAME: 'operator@example.test',
    E2E_PASSWORD: randomBytes(24).toString('base64url'),
    E2E_COLLEAGUE_USERNAME: 'colleague@example.test',
    E2E_COLLEAGUE_PASSWORD: randomBytes(24).toString('base64url'),
    E2E_OUTSIDER_USERNAME: 'former-member@example.test',
    E2E_OUTSIDER_PASSWORD: randomBytes(24).toString('base64url'),
    E2E_IMAP_PORT: String(imap.port),
    E2E_IMAP_USERNAME: imapUser,
    E2E_IMAP_PASSWORD: imapPassword,
    E2E_IMAP_LOG: imapLog,
    // Test-only: trust the fixture's certificate and allow its loopback address.
    IMAP_CA_CERT: imap.ca,
    IMAP_ALLOW_PRIVATE_HOSTS: 'true',
    MAIL_MOVES_ENABLED: 'false',
    MAIL_WATCH_ENABLED: 'false',
    MAILBOX_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    SOURCE_REVISION: process.env.SOURCE_REVISION || 'working-tree'
  }
  await command(['bun', 'run', 'db:migrate'], env)
  await command(['bun', 'e2e/auth-fixture.ts'], env)
  await command(['bun', 'e2e/seed.ts'], env)
  await command(['bun', 'run', 'build'], env)
  // The production worker entry point, not a test double.
  worker = Bun.spawn(['bun', 'server/worker.ts'], {
    env,
    stdout: 'inherit',
    stderr: 'inherit'
  })
  if (process.argv.includes('--preview')) {
    // Disposable local preview using the same isolated fixtures, authentication and production build.
    await command(['bun', 'e2e/preview.ts'], env)
  } else {
    const filters = process.argv.slice(2)
    await command(['bun', 'x', 'playwright', 'test', ...filters], env)
    // A filtered run is a developer convenience; only full runs must prove
    // that nothing was skipped, retried or silently dropped.
    if (!filters.length) await command(['bun', 'e2e/verify-results.ts'], env)
  }
} finally {
  worker?.kill()
  if (worker) await worker.exited
  await imap?.stop()
  await database.cleanup()
}
