import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
export async function freePort() {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No free port')
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return address.port
}
export async function command(
  cmd: string[],
  env: Record<string, string | undefined> = process.env
) {
  const child = Bun.spawn(cmd, { env, stdout: 'inherit', stderr: 'inherit' })
  if (await child.exited) throw new Error(`${cmd[0]} failed`)
}
// Postgres refuses to start on macOS when the shell sets no valid locale
// ("postmaster became multithreaded during startup"). The cluster is created
// with --no-locale, so pin the C locale for its processes on every machine.
const postgresEnv = { ...process.env, LC_ALL: 'C' }
export async function testDatabase() {
  const path = await mkdtemp(join(tmpdir(), 'postroom-db-'))
  const port = await freePort()
  const cleanup = async () => {
    await Bun.spawn(
      ['pg_ctl', '-D', path + '/data', 'stop', '-m', 'immediate'],
      { stdout: 'ignore', stderr: 'ignore' }
    ).exited
    await rm(path, { recursive: true, force: true })
  }
  try {
    await command(
      [
        'initdb',
        '-D',
        path + '/data',
        '-U',
        'postgres',
        '-A',
        'trust',
        '--no-locale',
        '--encoding=UTF8'
      ],
      postgresEnv
    )
    await command(
      [
        'pg_ctl',
        '-D',
        path + '/data',
        '-l',
        path + '/postgres.log',
        '-o',
        `-h 127.0.0.1 -p ${port} -k ${path}`,
        '-w',
        'start'
      ],
      postgresEnv
    )
    return { url: `postgres://postgres@127.0.0.1:${port}/postgres`, cleanup }
  } catch (e) {
    await cleanup()
    throw e
  }
}
