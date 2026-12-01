import { mkdir } from 'node:fs/promises'
import { exportSPKI, generateKeyPair, SignJWT } from 'jose'
import { command, freePort, testDatabase } from '../scripts/test-db'
const database = await testDatabase()
let worker: ReturnType<typeof Bun.spawn> | undefined
try {
  const port = await freePort()
  const origin = `http://127.0.0.1:${port}`
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const key = await exportSPKI(publicKey)
  const token = async (sub: string) =>
    new SignJWT({ sid: 'sess_postroom_e2e', azp: origin, v: 2, fva: [0, -1] })
      .setProtectedHeader({ alg: 'RS256', kid: 'e2e', cat: 'cl_B7d4PD111AAA' })
      .setIssuer('https://clerk.postroom.test')
      .setSubject(sub)
      .setIssuedAt()
      .setNotBefore(Math.floor(Date.now() / 1000) - 5)
      .setExpirationTime('1h')
      .sign(privateKey)
  const env = {
    ...process.env,
    DATABASE_URL: database.url,
    APP_ORIGIN: origin,
    PORT: String(port),
    HOST: '127.0.0.1',
    CLERK_JWT_KEY: key,
    CLERK_SECRET_KEY: 'sk_live_fixture_not_a_real_secret',
    VITE_CLERK_PUBLISHABLE_KEY:
      'pk_live_' + Buffer.from('clerk.postroom.test$').toString('base64'),
    CLERK_ALLOWED_USER_IDS: 'user_postroom_e2e',
    MAIL_MOVES_ENABLED: 'false',
    SOURCE_REVISION: process.env.SOURCE_REVISION || 'working-tree',
    E2E_SESSION_TOKEN: await token('user_postroom_e2e'),
    E2E_DENIED_TOKEN: await token('user_not_allowed')
  }
  await mkdir(process.env.E2E_ARTIFACT_DIR || 'artifacts/e2e', {
    recursive: true
  })
  await command(['bun', 'run', 'db:migrate'], env)
  await command(['bun', 'run', 'db:seed'], env)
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
