import { mkdir, readFile } from 'node:fs/promises'
import { command, testDatabase } from '../scripts/test-db'

// Raise when adding tests. A file that silently stops being discovered, or a
// skipped test, must fail the run instead of passing with less coverage.
const MINIMUM_TESTS = 58
const report = 'artifacts/unit/junit.xml'

await mkdir('artifacts/unit', { recursive: true })
const database = await testDatabase()
try {
  const env = {
    ...process.env,
    DATABASE_URL: database.url,
    TEST_DATABASE_URL: database.url
  }
  await command(['bun', 'run', 'db:migrate'], env)
  await command(
    [
      'bun',
      'test',
      './tests',
      '--reporter=junit',
      '--reporter-outfile=' + report
    ],
    env
  )
} finally {
  await database.cleanup()
}

const root = (await readFile(report, 'utf8')).match(/<testsuites\b[^>]*>/)?.[0]
const count = (name: string) =>
  Number(root?.match(new RegExp(`\\b${name}="(\\d+)"`))?.[1] ?? NaN)
const [tests, failures, skipped] = ['tests', 'failures', 'skipped'].map(count)
console.log(
  `Unit results: ${tests} tests, ${failures} failed, ${skipped} skipped`
)
const problems = [
  !(tests >= MINIMUM_TESTS) &&
    `only ${tests} tests ran, expected at least ${MINIMUM_TESTS}`,
  failures !== 0 && `${failures} failed`,
  skipped !== 0 && `${skipped} skipped`
].filter(Boolean)
if (problems.length) {
  console.error('Unit suite is incomplete: ' + problems.join(', '))
  process.exit(1)
}
