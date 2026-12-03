import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

// Mailbox passwords are sealed with AES-256-GCM using a host-only key. The
// account owner and ID are authenticated data, so a sealed value cannot be
// copied to another account or user row.
export function mailboxKey(
  runtime: Record<string, string | undefined> = process.env
) {
  const raw = runtime.MAILBOX_ENCRYPTION_KEY
  if (!raw) return undefined
  const key = Buffer.from(raw, 'base64')
  if (key.length !== 32)
    throw new Error('MAILBOX_ENCRYPTION_KEY must be 32 bytes, base64 encoded')
  return key
}
const context = (userId: string, accountId: string) =>
  Buffer.from(`postroom-mail-account:v1:${userId}:${accountId}`)

export function sealSecret(
  plain: string,
  userId: string,
  accountId: string,
  key: Buffer
) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(context(userId, accountId))
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return ['v1', iv, cipher.getAuthTag(), data]
    .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
    .join('.')
}

export function openSecret(
  sealed: string,
  userId: string,
  accountId: string,
  key: Buffer
) {
  const [version, iv, tag, data] = sealed.split('.')
  if (version !== 'v1' || !iv || !tag || data === undefined)
    throw new Error('Unsupported mailbox secret')
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(iv, 'base64url')
  )
  decipher.setAAD(context(userId, accountId))
  decipher.setAuthTag(Buffer.from(tag, 'base64url'))
  return Buffer.concat([
    decipher.update(Buffer.from(data, 'base64url')),
    decipher.final()
  ]).toString('utf8')
}
