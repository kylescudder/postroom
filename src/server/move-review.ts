import { and, eq, inArray, isNull, max, or, sql } from 'drizzle-orm'
import { db } from './db'
import { PublicError } from './store'
import { attempts, messages, runs, mailAccounts } from './schema'
import { RunError } from './run-failure'
import { mailIdentity, type Mailbox, type MoveReceipt } from './mailbox'
import type { Mail } from '../lib/rules'

const unresolved = inArray(attempts.status, ['pending', 'uncertain'])
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

type OwnerResolution = 'owner_moved' | 'owner_released'
async function finishReview(
  tx: Transaction,
  row: { id: string; messageId: string; runId: string },
  result: OwnerResolution | MoveReceipt
) {
  const released = result === 'owner_released'
  const completion = typeof result === 'string' ? null : result
  const resolvedAt = new Date().toISOString()
  const [changed] = await tx
    .update(attempts)
    .set({
      status: released ? 'released' : 'confirmed',
      resolvedAt,
      resolution: typeof result === 'string' ? result : 'automatic',
      completion
    })
    .where(and(eq(attempts.id, row.id), unresolved))
    .returning({ id: attempts.id })
  if (!changed)
    throw new PublicError('This move has already been reviewed.', 409)
  await tx
    .update(messages)
    .set({
      outcome: released ? 'not_moved' : 'moved',
      destinationUid: completion?.destinationUid ?? null
    })
    .where(eq(messages.id, row.messageId))
  // Keep the original interruption, errors and timestamps in the audit trail.
  const outcomes = await tx
    .select({ outcome: messages.outcome, n: sql<number>`count(*)::int` })
    .from(messages)
    .where(eq(messages.runId, row.runId))
    .groupBy(messages.outcome)
  await tx
    .update(runs)
    .set({ counts: Object.fromEntries(outcomes.map((m) => [m.outcome, m.n])) })
    .where(eq(runs.id, row.runId))
}

// Called only by a live worker holding the session mailbox lock.
export async function heldMessages(
  accountId: string,
  revision: number,
  mailbox: Mailbox,
  assertLock: () => Promise<void>
) {
  const rows = await db
    .select({
      id: attempts.id,
      messageId: messages.id,
      runId: runs.id,
      accountId: runs.accountId,
      uid: messages.uid,
      uidValidity: messages.uidValidity,
      subject: messages.subject,
      date: messages.date,
      decision: messages.decision,
      identity: attempts.identityHash,
      revision: attempts.accountRevision
    })
    .from(attempts)
    .innerJoin(messages, eq(messages.id, attempts.messageId))
    .innerJoin(runs, eq(runs.id, messages.runId))
    .where(
      and(unresolved, or(eq(runs.accountId, accountId), isNull(runs.accountId)))
    )
    .orderBy(sql`${attempts.checkedAt} asc nulls first`, attempts.createdAt)
  // A legacy intent with no account cannot safely be scoped to one inbox.
  if (rows.some((row) => !row.accountId))
    throw new RunError(
      'An older move has no mail account. Ask the operator to review it.'
    )

  // Rotate through one eligible check per run. An ambiguous result, a missing
  // folder or an unavailable provider must never authorize another MOVE.
  const row = rows.find(
    (r) =>
      r.revision === revision &&
      r.identity &&
      r.date &&
      r.subject &&
      r.decision.destination
  )
  if (
    row &&
    row.identity &&
    row.date &&
    row.subject &&
    row.decision.destination
  ) {
    const completion = await mailbox
      .findMoved({
        uid: row.uid,
        uidValidity: row.uidValidity,
        identity: row.identity,
        date: row.date,
        subject: row.subject,
        destination: row.decision.destination
      })
      .catch(() => undefined)
    await assertLock()
    await db
      .update(attempts)
      .set({ checkedAt: new Date().toISOString() })
      .where(eq(attempts.id, row.id))
    if (completion)
      await db.transaction((tx) => finishReview(tx, row, completion))
  }

  // Keep the original hold for the rest of this pass, even after confirmation.
  // Returns the attempt that holds the message, recorded on its run row.
  return (mail: Mail) =>
    rows.find(
      (row) =>
        (row.uidValidity === mail.uidValidity && row.uid === mail.uid) ||
        (row.identity && row.identity === mailIdentity(mail)) ||
        (row.uidValidity !== mail.uidValidity &&
          row.subject === mail.subject &&
          row.date === mail.date)
    )?.id
}

const reviewable = inArray(runs.status, ['partial', 'interrupted', 'failed'])
// Every live run that skipped a message because of this attempt.
const holds = db
  .select({
    attemptId: messages.heldBy,
    count: sql<number>`count(*)::int`.as('held_count'),
    last: max(runs.createdAt).as('last_held_at')
  })
  .from(messages)
  .innerJoin(runs, eq(runs.id, messages.runId))
  .where(eq(messages.outcome, 'held'))
  .groupBy(messages.heldBy)
  .as('holds')
export function listReviews(userId: string) {
  return db
    .select({
      id: attempts.id,
      runId: runs.id,
      accountName: runs.accountName,
      subject: messages.subject,
      date: messages.date,
      createdAt: attempts.createdAt,
      destination: sql<string>`${messages.decision}->>'destination'`,
      heldCount: sql<number>`coalesce(${holds.count}, 0)`,
      lastHeldAt: holds.last
    })
    .from(attempts)
    .innerJoin(messages, eq(attempts.messageId, messages.id))
    .innerJoin(runs, eq(messages.runId, runs.id))
    .innerJoin(mailAccounts, eq(mailAccounts.id, runs.accountId))
    .leftJoin(holds, eq(holds.attemptId, attempts.id))
    .where(
      and(
        eq(runs.userId, userId),
        eq(mailAccounts.userId, userId),
        unresolved,
        reviewable
      )
    )
    .orderBy(attempts.createdAt)
}

// An owner attests to a result after inspecting both folders. This path never
// connects to a mailbox or queues a run. Do not race an active worker.
export async function reviewMove(
  userId: string,
  id: string,
  result: OwnerResolution
) {
  return db.transaction(async (tx) => {
    const [lock] = await tx.execute(
      sql`select pg_try_advisory_xact_lock(8104616) as acquired`
    )
    if (!lock.acquired)
      throw new PublicError(
        'The worker is busy. Wait for the current run to finish and try again.',
        409
      )
    const [row] = await tx
      .select({ id: attempts.id, messageId: messages.id, runId: runs.id })
      .from(attempts)
      .innerJoin(messages, eq(attempts.messageId, messages.id))
      .innerJoin(runs, eq(messages.runId, runs.id))
      .innerJoin(mailAccounts, eq(mailAccounts.id, runs.accountId))
      .where(
        and(
          eq(attempts.id, id),
          eq(runs.userId, userId),
          eq(mailAccounts.userId, userId),
          reviewable
        )
      )
      .for('update')
    if (!row) throw new PublicError('Move not found', 404)
    await finishReview(tx, row, result)
    return { runId: row.runId }
  })
}
