import { expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import {
  createImapClient,
  describeMailboxError,
  isPublicAddress,
  MailboxError,
  resolveMailHost
} from '../src/server/mailbox'
import { mailboxKey, openSecret, sealSecret } from '../src/server/mail-secret'
import { accountInput } from '../src/lib/accounts'

test('only public internet addresses are accepted as mail servers', () => {
  for (const address of [
    '127.0.0.1',
    '10.1.2.3',
    '172.20.0.5',
    '192.168.0.8',
    '100.101.102.103',
    '169.254.169.254',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::',
    'fd7a:115c:a1e0::1',
    'fe80::1',
    '::ffff:192.168.0.8',
    '::ffff:7f00:1',
    '64:ff9b::a00:1',
    'not-an-address'
  ])
    expect([address, isPublicAddress(address)]).toEqual([address, false])
  for (const address of [
    '1.1.1.1',
    '17.42.251.40',
    '2a00:1450:4009:81f::200e',
    '::ffff:8.8.8.8'
  ])
    expect([address, isPublicAddress(address)]).toEqual([address, true])
})

test('host names resolving to local addresses are refused before connecting', async () => {
  await expect(resolveMailHost('localhost', false)).rejects.toMatchObject({
    reason: 'private_host'
  })
  expect(await resolveMailHost('localhost', true)).toMatch(/^(127\.|::1)/)
  await expect(
    resolveMailHost('postroom-missing.invalid', false)
  ).rejects.toMatchObject({ reason: 'dns' })
})

test('certificates are verified against the entered server name', () => {
  const client = createImapClient({
    host: 'imap.example.test',
    port: 993,
    username: 'u',
    password: 'p'
  }) as unknown as { servername: string; secureConnection: boolean }
  expect(client.servername).toBe('imap.example.test')
  expect(() =>
    createImapClient({ host: 'x.test', port: 993, username: 'u', password: '' })
  ).toThrow(MailboxError)
})

test('connection failures are explained without provider text', () => {
  const secret = 'LOGIN hunter2 rejected for user@example.test'
  const cases: [unknown, string][] = [
    [new MailboxError('private_host'), 'private or local'],
    [new MailboxError('dns'), 'could not be found'],
    [new MailboxError('move'), 'MOVE'],
    [
      Object.assign(new Error(secret), { authenticationFailed: true }),
      'username or password'
    ],
    [
      Object.assign(new Error(secret), {
        code: 'ERR_TLS_CERT_ALTNAME_INVALID'
      }),
      'certificate'
    ],
    [Object.assign(new Error(secret), { code: 'ETIMEDOUT' }), 'in time'],
    [new Error(secret), 'Could not connect']
  ]
  for (const [error, text] of cases) {
    const message = describeMailboxError(error)
    expect(message).toContain(text)
    expect(message).not.toContain('hunter2')
  }
})

test('sealed passwords are bound to their user and account', () => {
  const key = randomBytes(32)
  const sealed = sealSecret('app-password', 'user-a', 'account-1', key)
  expect(sealed).not.toContain('app-password')
  expect(openSecret(sealed, 'user-a', 'account-1', key)).toBe('app-password')
  expect(sealSecret('app-password', 'user-a', 'account-1', key)).not.toBe(
    sealed
  )
  expect(() => openSecret(sealed, 'user-b', 'account-1', key)).toThrow()
  expect(() => openSecret(sealed, 'user-a', 'account-2', key)).toThrow()
  expect(() =>
    openSecret(sealed, 'user-a', 'account-1', randomBytes(32))
  ).toThrow()
  expect(mailboxKey({})).toBeUndefined()
  expect(() => mailboxKey({ MAILBOX_ENCRYPTION_KEY: 'c2hvcnQ=' })).toThrow(
    '32 bytes'
  )
  expect(
    mailboxKey({ MAILBOX_ENCRYPTION_KEY: key.toString('base64') })
  ).toEqual(key)
})

test('account input is validated and a blank password keeps the stored one', () => {
  const parsed = accountInput.parse({
    name: ' Personal ',
    host: 'IMAP.Example.com',
    username: 'me@example.com',
    password: ''
  })
  expect(parsed).toEqual({
    name: 'Personal',
    host: 'imap.example.com',
    port: 993,
    username: 'me@example.com',
    password: undefined
  })
  for (const host of [
    '192.168.0.8',
    'imap example.com',
    'imap.example.com:993',
    ''
  ])
    expect(
      accountInput.safeParse({ name: 'x', host, username: 'u' }).success
    ).toBe(false)
  expect(
    accountInput.safeParse({
      name: 'x',
      host: 'imap.example.com',
      username: 'u\r\nA1 LOGOUT'
    }).success
  ).toBe(false)
})
