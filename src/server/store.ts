import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  getTableColumns,
  and,
  desc,
  eq,
  inArray,
  isNull,
  sql as query
} from 'drizzle-orm'
import type { runFilters } from '../lib/run-filters'
import { db } from './db'
import {
  rules,
  revisions,
  runs,
  messages,
  attempts,
  mailAccounts,
  authUser
} from './schema'
import {
  accountChoiceMessage,
  accountChoiceMissing,
  appliesTo,
  ruleInput,
  type Rule
} from '../lib/rules'
import { accountInput, type MailAccount } from '../lib/accounts'
import { mailboxKey, openSecret, sealSecret } from './mail-secret'
import type { MailboxConfig } from './mailbox'
export class PublicError extends Error {
  constructor(
    message: string,
    public status = 400
  ) {
    super(message)
  }
}
type Reader = Pick<typeof db, 'select'>
const MAX_ACCOUNTS = 10

export const listRules = async (
  userId: string,
  store: Reader = db
): Promise<Rule[]> =>
  (
    await store
      .select()
      .from(rules)
      .where(and(eq(rules.userId, userId), eq(rules.retired, false)))
      .orderBy(desc(rules.updatedAt))
  ).map((r) => {
    const parsed = ruleInput.safeParse(r.definition)
    const definition = parsed.success
      ? parsed.data
      : {
          name: r.definition.name || 'Rule requiring migration',
          destination: r.definition.destination || 'INBOX',
          schemaVersion: 2 as const,
          kind: 'conditions' as const,
          value: '',
          subjectContains: '',
          keepSubjects: [],
          replyDomain: '',
          accountScope: 'selected' as const,
          accountIds: [],
          enabled: false
        }
    return {
      ...definition,
      id: r.id,
      revision: r.revision,
      updatedAt: r.updatedAt,
      ...(!parsed.success ? { migrationRequired: true } : {})
    }
  })

async function assertOwnAccounts(
  store: Reader,
  userId: string,
  accountIds: string[]
) {
  if (!accountIds.length) return
  const found = await store
    .select({ id: mailAccounts.id })
    .from(mailAccounts)
    .where(
      and(eq(mailAccounts.userId, userId), inArray(mailAccounts.id, accountIds))
    )
  if (found.length !== accountIds.length)
    throw new PublicError(
      'A selected mail account no longer exists. Reload and choose again.',
      409
    )
}

export async function saveRule(
  raw: unknown,
  userId: string,
  id?: string,
  revision?: number
) {
  const definition = ruleInput.parse(raw)
  if (accountChoiceMissing(definition))
    throw new PublicError(accountChoiceMessage)
  return db.transaction(async (tx) => {
    await assertOwnAccounts(tx, userId, definition.accountIds)
    const row = id
      ? (
          await tx
            .update(rules)
            .set({
              definition,
              revision: (revision || 0) + 1,
              updatedAt: new Date().toISOString()
            })
            .where(
              and(
                eq(rules.id, id),
                eq(rules.userId, userId),
                eq(rules.revision, revision || 0)
              )
            )
            .returning()
        )[0]
      : (await tx.insert(rules).values({ definition, userId }).returning())[0]
    if (!row)
      throw new PublicError('This rule changed. Reload before saving.', 409)
    await tx.insert(revisions).values({
      ruleId: row.id,
      revision: row.revision,
      definition,
      author: userId
    })
    return {
      ...definition,
      id: row.id,
      revision: row.revision,
      updatedAt: row.updatedAt
    }
  })
}
// The latest finished live run for each of the owner's accounts, where it
// failed. A later successful run clears the problem.
export async function listFailures(userId: string) {
  const latest = await db
    .selectDistinctOn([runs.accountId], {
      id: runs.id,
      accountName: runs.accountName,
      mode: runs.mode,
      trigger: runs.trigger,
      status: runs.status,
      createdAt: runs.createdAt,
      counts: runs.counts,
      error: runs.error
    })
    .from(runs)
    .innerJoin(mailAccounts, eq(mailAccounts.id, runs.accountId))
    .where(
      and(
        eq(runs.userId, userId),
        eq(mailAccounts.userId, userId),
        eq(runs.mode, 'live'),
        inArray(runs.status, ['succeeded', 'partial', 'failed', 'interrupted'])
      )
    )
    .orderBy(runs.accountId, desc(runs.createdAt))
  return latest
    .filter((run) => run.status === 'failed' || run.status === 'interrupted')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}
export const countRuns = (userId: string) =>
  db.$count(runs, eq(runs.userId, userId))

export const runPageSize = 50

export const listRuns = (
  userId: string,
  {
    before,
    from,
    to,
    status,
    mode,
    trigger,
    q
  }: z.infer<typeof runFilters> = {},
  limit = runPageSize
) => {
  // Resolve the cursor in Postgres to keep the full timestamp precision.
  const cursor = before
    ? db
        .select({ createdAt: runs.createdAt, id: runs.id })
        .from(runs)
        .where(and(eq(runs.userId, userId), eq(runs.id, before)))
    : undefined
  return db
    .select({
      id: runs.id,
      accountName: runs.accountName,
      mode: runs.mode,
      trigger: runs.trigger,
      status: runs.status,
      createdAt: runs.createdAt,
      counts: runs.counts
    })
    .from(runs)
    .where(
      and(
        eq(runs.userId, userId),
        status ? eq(runs.status, status) : undefined,
        mode ? eq(runs.mode, mode) : undefined,
        trigger ? eq(runs.trigger, trigger) : undefined,
        q
          ? query`strpos(lower(concat_ws(' ', ${runs.id}, ${runs.status}, ${runs.mode}, ${runs.accountName})), lower(${q})) > 0`
          : undefined,
        // Convert each local midnight separately. A London day can last 23 or 25 hours.
        from
          ? query`${runs.createdAt} >= (${from}::date::timestamp at time zone 'Europe/London')`
          : undefined,
        to
          ? query`${runs.createdAt} < ((${to}::date + 1)::timestamp at time zone 'Europe/London')`
          : undefined,
        cursor ? query`(${runs.createdAt}, ${runs.id}) < ${cursor}` : undefined
      )
    )
    .orderBy(desc(runs.createdAt), desc(runs.id))
    .limit(limit)
}
export async function getRun(userId: string, id: string) {
  const run = (
    await db
      .select()
      .from(runs)
      .where(and(eq(runs.id, id), eq(runs.userId, userId)))
  )[0]
  if (!run) throw new PublicError('Run not found', 404)
  return {
    ...run,
    messages: await db
      .select({
        ...getTableColumns(messages),
        resolution: attempts.resolution,
        resolvedAt: attempts.resolvedAt
      })
      .from(messages)
      .leftJoin(attempts, eq(messages.id, attempts.messageId))
      .where(eq(messages.runId, id))
  }
}
export async function history(userId: string, id: string) {
  const owned = await db
    .select({ id: rules.id })
    .from(rules)
    .where(and(eq(rules.id, id), eq(rules.userId, userId)))
  if (!owned.length) throw new PublicError('Rule not found', 404)
  return db
    .select()
    .from(revisions)
    .where(eq(revisions.ruleId, id))
    .orderBy(desc(revisions.revision))
}

// ---- Mail accounts -------------------------------------------------------

const publicAccount = {
  id: mailAccounts.id,
  name: mailAccounts.name,
  host: mailAccounts.host,
  port: mailAccounts.port,
  username: mailAccounts.username,
  revision: mailAccounts.revision,
  checkStatus: mailAccounts.checkStatus,
  checkMessage: mailAccounts.checkMessage,
  checkedAt: mailAccounts.checkedAt,
  listenerStatus: mailAccounts.listenerStatus,
  listenerAt: mailAccounts.listenerAt,
  createdAt: mailAccounts.createdAt,
  updatedAt: mailAccounts.updatedAt
}
export const listAccounts = (userId: string): Promise<MailAccount[]> =>
  db
    .select(publicAccount)
    .from(mailAccounts)
    .where(eq(mailAccounts.userId, userId))
    .orderBy(mailAccounts.createdAt)

function requireKey() {
  const key = mailboxKey()
  if (!key)
    throw new PublicError(
      'Mail accounts are not available yet. Ask the operator to configure mailbox encryption.',
      503
    )
  return key
}

export async function saveAccount(
  raw: unknown,
  userId: string,
  id?: string,
  revision?: number
): Promise<MailAccount> {
  const input = accountInput.parse(raw)
  const key = requireKey()
  return db.transaction(async (tx) => {
    if (!id) {
      if (!input.password)
        throw new PublicError('Enter the mailbox password.', 400)
      const owned = await tx
        .select({ id: mailAccounts.id })
        .from(mailAccounts)
        .where(eq(mailAccounts.userId, userId))
      if (owned.length >= MAX_ACCOUNTS)
        throw new PublicError(
          `You can connect up to ${MAX_ACCOUNTS} mail accounts.`,
          409
        )
      const accountId = randomUUID()
      return (
        await tx
          .insert(mailAccounts)
          .values({
            id: accountId,
            userId,
            name: input.name,
            host: input.host,
            port: input.port,
            username: input.username,
            secret: sealSecret(input.password, userId, accountId, key)
          })
          .returning(publicAccount)
      )[0]
    }
    const current = (
      await tx
        .select()
        .from(mailAccounts)
        .where(and(eq(mailAccounts.id, id), eq(mailAccounts.userId, userId)))
    )[0]
    if (!current) throw new PublicError('Mail account not found', 404)
    if (current.revision !== revision)
      throw new PublicError('This account changed. Reload before saving.', 409)
    const connectionChanged =
      !!input.password ||
      input.host !== current.host ||
      input.port !== current.port ||
      input.username !== current.username
    const row = (
      await tx
        .update(mailAccounts)
        .set({
          name: input.name,
          host: input.host,
          port: input.port,
          username: input.username,
          ...(input.password
            ? { secret: sealSecret(input.password, userId, id, key) }
            : {}),
          ...(connectionChanged
            ? {
                checkStatus: 'unchecked' as const,
                checkMessage: null,
                checkedAt: null,
                listenerStatus: null,
                listenerAt: null
              }
            : {}),
          revision: current.revision + 1,
          updatedAt: new Date().toISOString()
        })
        .where(
          and(
            eq(mailAccounts.id, id),
            eq(mailAccounts.revision, current.revision)
          )
        )
        .returning(publicAccount)
    )[0]
    if (!row)
      throw new PublicError('This account changed. Reload before saving.', 409)
    return row
  })
}

export async function deleteAccount(userId: string, id: string) {
  return db.transaction(async (tx) => {
    await tx.execute(query`select pg_advisory_xact_lock(8104617)`)
    const account = (
      await tx
        .select({ id: mailAccounts.id })
        .from(mailAccounts)
        .where(and(eq(mailAccounts.id, id), eq(mailAccounts.userId, userId)))
        .for('update')
    )[0]
    if (!account) throw new PublicError('Mail account not found', 404)
    const scoped = (await listRules(userId, tx)).filter(
      (r) => r.accountScope === 'selected' && r.accountIds.includes(id)
    )
    if (scoped.length)
      throw new PublicError(
        `Remove this account from ${scoped.length === 1 ? '1 rule' : scoped.length + ' rules'} before deleting it.`,
        409
      )
    const active = await tx
      .select({ id: runs.id })
      .from(runs)
      .where(
        and(eq(runs.accountId, id), inArray(runs.status, ['queued', 'running']))
      )
      .limit(1)
    if (active.length)
      throw new PublicError(
        'Wait for this account’s queued or running runs to finish before deleting it.',
        409
      )
    const unresolved = await tx
      .select({ id: attempts.id })
      .from(attempts)
      .innerJoin(messages, eq(attempts.messageId, messages.id))
      .innerJoin(runs, eq(messages.runId, runs.id))
      .where(
        and(
          eq(runs.accountId, id),
          inArray(attempts.status, ['pending', 'uncertain'])
        )
      )
      .limit(1)
    if (unresolved.length)
      throw new PublicError(
        'This account has unresolved move attempts. They must be reviewed before it can be deleted.',
        409
      )
    // Run history keeps the account name; the link becomes null.
    await tx.delete(mailAccounts).where(eq(mailAccounts.id, id))
    return { deleted: true }
  })
}

export async function loadMailboxConfig(
  accountId: string,
  userId?: string
): Promise<
  | { config: MailboxConfig; userId: string; name: string; revision: number }
  | undefined
> {
  const row = (
    await db
      .select()
      .from(mailAccounts)
      .where(
        userId
          ? and(eq(mailAccounts.id, accountId), eq(mailAccounts.userId, userId))
          : eq(mailAccounts.id, accountId)
      )
  )[0]
  if (!row) return undefined
  const key = mailboxKey()
  if (!key) throw new Error('Mailbox encryption key is not configured')
  return {
    userId: row.userId,
    name: row.name,
    revision: row.revision,
    config: {
      host: row.host,
      port: row.port,
      username: row.username,
      password: openSecret(row.secret, row.userId, row.id, key)
    }
  }
}

export async function recordAccountCheck(
  userId: string,
  id: string,
  revision: number,
  result: { ok: true } | { ok: false; message: string }
) {
  // A result for credentials that have since changed is discarded.
  const row = (
    await db
      .update(mailAccounts)
      .set({
        checkStatus: result.ok ? 'ok' : 'failed',
        checkMessage: result.ok ? null : result.message,
        checkedAt: new Date().toISOString()
      })
      .where(
        and(
          eq(mailAccounts.id, id),
          eq(mailAccounts.userId, userId),
          eq(mailAccounts.revision, revision)
        )
      )
      .returning(publicAccount)
  )[0]
  if (row) return row
  const current = (await listAccounts(userId)).find((a) => a.id === id)
  if (!current) throw new PublicError('Mail account not found', 404)
  return current
}

export const listWatchedAccounts = () =>
  db
    .select({ id: mailAccounts.id, revision: mailAccounts.revision })
    .from(mailAccounts)
    .innerJoin(authUser, eq(mailAccounts.userId, authUser.id))

export async function setListenerStatus(
  accountId: string,
  status: 'listening' | 'retrying'
) {
  await db
    .update(mailAccounts)
    .set({ listenerStatus: status, listenerAt: new Date().toISOString() })
    .where(eq(mailAccounts.id, accountId))
}

// ---- Runs ----------------------------------------------------------------

const snapshotFor = (all: Rule[], accountId: string) =>
  all.filter((rule) => appliesTo(rule, accountId))

export async function queueRun(
  userId: string,
  mode: 'dry_run' | 'live',
  trigger: string,
  accountId?: string
) {
  if (mode === 'live' && process.env.MAIL_MOVES_ENABLED !== 'true')
    throw new PublicError(
      'Live moves are disabled. Ask the operator to complete mailbox verification before enabling them.',
      409
    )
  const accounts = (await listAccounts(userId)).filter(
    (a) => !accountId || a.id === accountId
  )
  if (accountId && !accounts.length)
    throw new PublicError('Mail account not found', 404)
  if (!accounts.length)
    throw new PublicError('Add a mail account before starting a run.', 409)
  const all = await listRules(userId)
  const planned = accounts
    .map((account) => ({ account, snapshot: snapshotFor(all, account.id) }))
    .filter((p) => p.snapshot.some((r) => r.enabled))
  if (!planned.length)
    throw new PublicError(
      'Enable at least one rule for a mail account before starting a run.',
      409
    )
  return db
    .insert(runs)
    .values(
      planned.map(({ account, snapshot }) => ({
        userId,
        accountId: account.id,
        accountName: account.name,
        mode,
        trigger,
        snapshot,
        sourceRevision: process.env.SOURCE_REVISION || 'development'
      }))
    )
    .returning()
}

// Coalesce notifications across workers without blocking the mailbox execution lock.
// A running sweep may have one queued successor for arrivals it has not seen.
export async function queueMailboxRun(
  accountId: string,
  trigger: 'imap' | 'schedule' = 'imap',
  requestedMode?: 'dry_run' | 'live'
) {
  return db.transaction(async (tx) => {
    await tx.execute(query`select pg_advisory_xact_lock(8104617)`)
    const mode =
      requestedMode ??
      (process.env.MAIL_MOVES_ENABLED === 'true' ? 'live' : 'dry_run')
    const account = (
      await tx
        .select({
          id: mailAccounts.id,
          userId: mailAccounts.userId,
          name: mailAccounts.name
        })
        .from(mailAccounts)
        .where(eq(mailAccounts.id, accountId))
    )[0]
    if (!account) return
    const queued = (
      await tx
        .select()
        .from(runs)
        .where(
          and(
            eq(runs.accountId, accountId),
            eq(runs.trigger, trigger),
            eq(runs.status, 'queued'),
            eq(runs.mode, mode)
          )
        )
        .limit(1)
    )[0]
    if (queued) return queued
    const snapshot = snapshotFor(await listRules(account.userId, tx), accountId)
    if (!snapshot.some((rule) => rule.enabled)) return
    return (
      await tx
        .insert(runs)
        .values({
          userId: account.userId,
          accountId,
          accountName: account.name,
          mode,
          trigger,
          snapshot,
          sourceRevision: process.env.SOURCE_REVISION || 'development'
        })
        .returning()
    )[0]
  })
}

// Host timer: one run per account that has enabled rules.
export async function queueScheduledRuns(mode: 'dry_run' | 'live') {
  if (mode === 'live' && process.env.MAIL_MOVES_ENABLED !== 'true')
    throw new PublicError('Live moves are disabled by the operator.', 409)
  let queued = 0
  for (const account of await listWatchedAccounts())
    if (await queueMailboxRun(account.id, 'schedule', mode)) queued++
  return queued
}

// ---- Operator tooling ----------------------------------------------------

export async function findUserByEmail(email: string) {
  return (
    await db
      .select({ id: authUser.id })
      .from(authUser)
      .where(eq(authUser.email, email.trim().toLowerCase()))
  )[0]
}

// Rules created before user scoping have no owner and are invisible until assigned.
export async function assignUnownedRules(userId: string, apply: boolean) {
  const unowned = await db
    .select({ id: rules.id })
    .from(rules)
    .where(isNull(rules.userId))
  if (apply && unowned.length)
    await db.update(rules).set({ userId }).where(isNull(rules.userId))
  return unowned.length
}

export async function importRules(
  raw: unknown,
  userId: string,
  author = 'private import'
) {
  const definitions = z
    .array(ruleInput)
    .min(1)
    .max(100)
    .parse(raw)
    .map((d) => ({ ...d, enabled: false }))
  if (new Set(definitions.map((d) => d.name)).size !== definitions.length)
    throw new PublicError('Import names must be unique')
  return db.transaction(async (tx) => {
    const lock = await tx.execute<{ locked: boolean }>(
      query`select pg_try_advisory_xact_lock(8104616) as locked`
    )
    if (!lock[0].locked)
      throw new PublicError(
        'Stop the mailbox worker before importing rules',
        409
      )
    for (const definition of definitions)
      await assertOwnAccounts(tx, userId, definition.accountIds)
    const existing = await tx
      .select()
      .from(rules)
      .where(eq(rules.userId, userId))
      .for('update')
    for (const definition of definitions) {
      const found = existing.filter(
        (r) => r.definition.name === definition.name && !r.retired
      )
      if (found.length > 1)
        throw new PublicError(
          'Multiple existing rules have an import name; resolve the duplicate names first',
          409
        )
      const row = found.length
        ? (
            await tx
              .update(rules)
              .set({
                definition,
                revision: found[0].revision + 1,
                updatedAt: new Date().toISOString()
              })
              .where(eq(rules.id, found[0].id))
              .returning()
          )[0]
        : (await tx.insert(rules).values({ definition, userId }).returning())[0]
      await tx
        .insert(revisions)
        .values({ ruleId: row.id, revision: row.revision, definition, author })
    }
    return definitions.length
  })
}
