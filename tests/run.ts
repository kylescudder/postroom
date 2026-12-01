import { command, testDatabase } from '../scripts/test-db'
const database = await testDatabase()
try {
  const env = {
    ...process.env,
    DATABASE_URL: database.url,
    TEST_DATABASE_URL: database.url
  }
  await command(['bun', 'run', 'db:migrate'], env)
  await command(['bun', 'test', './tests'], env)
} finally {
  await database.cleanup()
}
