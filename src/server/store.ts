import { z } from 'zod'
import { and, desc, eq, sql as query } from 'drizzle-orm'
import { db } from './db'
import { rules, revisions, runs, messages } from './schema'
import { ruleInput, type Rule } from '../lib/rules'
export class PublicError extends Error {
  constructor(
    message: string,
    public status = 400
  ) {
    super(message)
  }
}
export const listRules = async (
  store: Pick<typeof db, 'select'> = db
): Promise<Rule[]> =>
  (
    await store
      .select()
      .from(rules)
      .where(eq(rules.retired, false))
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

export async function saveRule(
  raw: unknown,
  author: string,
  id?: string,
  revision?: number
) {
  const definition = ruleInput.parse(raw)
  return db.transaction(async (tx) => {
    const row = id
      ? (
          await tx
            .update(rules)
            .set({
              definition,
              revision: (revision || 0) + 1,
              updatedAt: new Date().toISOString()
            })
            .where(and(eq(rules.id, id), eq(rules.revision, revision || 0)))
            .returning()
        )[0]
      : (await tx.insert(rules).values({ definition }).returning())[0]
    if (!row)
      throw new PublicError('This rule changed. Reload before saving.', 409)
    await tx
      .insert(revisions)
      .values({ ruleId: row.id, revision: row.revision, definition, author })
    return {
      ...definition,
      id: row.id,
      revision: row.revision,
      updatedAt: row.updatedAt
    }
  })
}
export const listRuns = () =>
  db.select().from(runs).orderBy(desc(runs.createdAt)).limit(100)
export async function getRun(id: string) {
  const run = (await db.select().from(runs).where(eq(runs.id, id)))[0]
  if (!run) throw new PublicError('Run not found', 404)
  return {
    ...run,
    messages: await db.select().from(messages).where(eq(messages.runId, id))
  }
}
export const history = (id: string) =>
  db
    .select()
    .from(revisions)
    .where(eq(revisions.ruleId, id))
    .orderBy(desc(revisions.revision))
export async function queueRun(mode: 'dry_run' | 'live', trigger: string) {
  if (mode === 'live' && process.env.MAIL_MOVES_ENABLED !== 'true')
    throw new PublicError(
      'Live moves are disabled. Ask the operator to complete mailbox verification before enabling them.',
      409
    )
  const snapshot = await listRules()
  if (!snapshot.some((r) => r.enabled))
    throw new PublicError(
      'Enable at least one rule before starting a run.',
      409
    )
  return (
    await db
      .insert(runs)
      .values({
        mode,
        trigger,
        snapshot,
        sourceRevision: process.env.SOURCE_REVISION || 'development'
      })
      .returning()
  )[0]
}

// Coalesce notifications across workers without blocking the mailbox execution lock.
// A running sweep may have one queued successor for arrivals it has not seen.
export async function queueMailboxRun() {
  return db.transaction(async (tx) => {
    await tx.execute(query`select pg_advisory_xact_lock(8104617)`)
    const mode = process.env.MAIL_MOVES_ENABLED === 'true' ? 'live' : 'dry_run'
    const queued = (
      await tx
        .select()
        .from(runs)
        .where(
          and(
            eq(runs.trigger, 'imap'),
            eq(runs.status, 'queued'),
            eq(runs.mode, mode)
          )
        )
        .limit(1)
    )[0]
    if (queued) return queued
    const snapshot = await listRules(tx)
    if (!snapshot.some((rule) => rule.enabled)) return
    return (
      await tx
        .insert(runs)
        .values({
          mode,
          trigger: 'imap',
          snapshot,
          sourceRevision: process.env.SOURCE_REVISION || 'development'
        })
        .returning()
    )[0]
  })
}

export async function importRules(raw: unknown, author = 'private import') {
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
    const existing = await tx.select().from(rules).for('update')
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
        : (await tx.insert(rules).values({ definition }).returning())[0]
      await tx
        .insert(revisions)
        .values({ ruleId: row.id, revision: row.revision, definition, author })
    }
    return definitions.length
  })
}
