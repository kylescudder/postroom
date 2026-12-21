import { asc, eq } from 'drizzle-orm'
import { db, sql } from './db'
import { runs, messages, attempts } from './schema'
import { appliesTo, ruleInput } from '../lib/rules'
import { evaluate } from './evaluator'
import {
  createMailbox,
  mailIdentity,
  type Mailbox,
  type MailboxConfig
} from './mailbox'
import { loadMailboxConfig } from './store'
import { heldMessages } from './move-review'
import {
  describeRunFailure,
  RunError,
  runFailureLog,
  type RunStage
} from './run-failure'
const now = () => new Date().toISOString()
export async function drainOne(
  factory: (config: MailboxConfig) => Mailbox = createMailbox,
  progress: () => Promise<void> = async () => {},
  log: (line: string) => void = (line) => console.error(line)
) {
  const lock = await sql.reserve()
  let acquired = false
  let mailbox: Mailbox | undefined
  let runId: string | undefined
  let stage: RunStage = 'preparing the run'
  try {
    const [state] =
      await lock`select pg_try_advisory_lock(8104616) as locked, pg_backend_pid() as pid`
    if (!state.locked) return false
    acquired = true
    await progress()
    const assertLock = async () => {
      const [connection] = await lock`select pg_backend_pid() as pid`
      if (connection.pid !== state.pid)
        throw new Error('Worker lock connection changed')
      await progress()
      if (runId)
        await db
          .update(runs)
          .set({ heartbeat: now() })
          .where(eq(runs.id, runId))
    }
    // A previous process can no longer own this mailbox lock. Pending moves remain unresolved.
    await db
      .update(runs)
      .set({
        status: 'interrupted',
        finishedAt: now(),
        error:
          'Worker stopped before completion. Inspect pending move intents before another live run.'
      })
      .where(eq(runs.status, 'running'))
    const run = (
      await db
        .select()
        .from(runs)
        .where(eq(runs.status, 'queued'))
        .orderBy(asc(runs.createdAt))
        .limit(1)
    )[0]
    if (!run) return false
    runId = run.id
    await db
      .update(runs)
      .set({ status: 'running', startedAt: now(), heartbeat: now() })
      .where(eq(runs.id, run.id))
    if (!run.accountId || !run.userId)
      throw new RunError(
        'This run has no mail account. Start a new run from the site.'
      )
    const account = await loadMailboxConfig(run.accountId, run.userId).catch(
      () => {
        throw new RunError(
          'The mail account could not be unlocked. Re-enter its password on the Mail accounts page.'
        )
      }
    )
    if (!account)
      throw new RunError('The mail account for this run was removed.')
    if (run.mode === 'live' && process.env.MAIL_MOVES_ENABLED !== 'true')
      throw new RunError('Live moves are disabled by the operator.')
    const accountId = run.accountId
    const enabled = run.snapshot.filter(
      (r) => r.enabled && appliesTo(r, accountId)
    )
    if (enabled.some((rule) => !ruleInput.safeParse(rule).success))
      throw new RunError(
        'Run snapshot contains an unsupported rule. Import a validated definition before retrying.'
      )
    if (!enabled.length) throw new RunError('This run has no enabled rules.')
    mailbox = factory(account.config)
    const held =
      run.mode === 'live'
        ? await heldMessages(accountId, account.revision, mailbox, assertLock)
        : undefined
    stage = 'opening the mailbox'
    await mailbox.open(
      [...new Set(enabled.map((r) => r.destination))],
      run.mode === 'live'
    )
    const seen = new Set<string>()
    // Initial discovery and one bounded pass for arrivals during the run.
    for (let pass = 0; pass < 2; pass++) {
      stage = 'searching the inbox'
      const candidates = await mailbox.discover(enabled)
      for (const mail of candidates) {
        const key = mail.uidValidity + ':' + mail.uid
        if (seen.has(key)) continue
        seen.add(key)
        await assertLock()
        const decision = evaluate(mail, enabled)
        const onHold = held?.(mail)
        const [record] = await db
          .insert(messages)
          .values({
            runId: run.id,
            uid: mail.uid,
            uidValidity: mail.uidValidity,
            subject: mail.subject,
            date: mail.date,
            decision,
            heldBy: onHold ?? null,
            outcome: onHold
              ? 'held'
              : decision.action === 'move'
                ? run.mode === 'dry_run'
                  ? 'would_move'
                  : 'not_attempted'
                : 'kept'
          })
          .returning()
        if (onHold || decision.action !== 'move' || run.mode === 'dry_run')
          continue
        stage = 'moving messages'
        if (!(await mailbox.exists(mail.uid, mail.uidValidity))) {
          await db
            .update(messages)
            .set({ outcome: 'externally_removed' })
            .where(eq(messages.id, record.id))
          continue
        }
        await assertLock()
        const attempt = await db.transaction(async (tx) => {
          await tx
            .update(messages)
            .set({ outcome: 'pending' })
            .where(eq(messages.id, record.id))
          return (
            await tx
              .insert(attempts)
              .values({
                messageId: record.id,
                identityHash: mailIdentity(mail),
                accountRevision: account.revision
              })
              .returning()
          )[0]
        })
        let completion: {
          destinationUid?: string
          destinationUidValidity?: string
        }
        try {
          completion = await mailbox.move(
            mail.uid,
            mail.uidValidity,
            decision.destination!
          )
          if (await mailbox.exists(mail.uid, mail.uidValidity))
            throw new Error('Source remained after MOVE')
        } catch (moveError) {
          await db.transaction(async (tx) => {
            await tx
              .update(attempts)
              .set({ status: 'uncertain', finishedAt: now() })
              .where(eq(attempts.id, attempt.id))
            await tx
              .update(messages)
              .set({
                outcome: 'uncertain',
                error: 'Move completion is uncertain. Do not retry blindly.'
              })
              .where(eq(messages.id, record.id))
          })
          // Stop the run: the next message must not proceed on an unhealthy connection.
          throw new RunError(
            'A move could not be confirmed, so the run stopped. Review this run before another live run.',
            { cause: moveError }
          )
        }
        await db.transaction(async (tx) => {
          await tx
            .update(attempts)
            .set({ status: 'confirmed', completion, finishedAt: now() })
            .where(eq(attempts.id, attempt.id))
          await tx
            .update(messages)
            .set({
              outcome: 'moved',
              destinationUid: completion.destinationUid
            })
            .where(eq(messages.id, record.id))
        })
      }
      if (run.mode === 'dry_run') break
    }
    stage = 'checking results'
    if (run.mode === 'live') {
      const remaining = await mailbox.discover(enabled)
      for (const mail of remaining) {
        if (seen.has(mail.uidValidity + ':' + mail.uid)) continue
        await db.insert(messages).values({
          runId: run.id,
          uid: mail.uid,
          uidValidity: mail.uidValidity,
          subject: mail.subject,
          date: mail.date,
          decision: evaluate(mail, enabled),
          outcome: 'deferred'
        })
      }
    }
    if (run.mode === 'live') {
      const retained = await db
        .select()
        .from(messages)
        .where(eq(messages.runId, run.id))
      for (const record of retained.filter((r) => r.outcome === 'kept')) {
        if (!(await mailbox.exists(record.uid, record.uidValidity)))
          await db
            .update(messages)
            .set({ outcome: 'externally_removed' })
            .where(eq(messages.id, record.id))
      }
    }
    const outcomes = await db
      .select({ outcome: messages.outcome })
      .from(messages)
      .where(eq(messages.runId, run.id))
    const counts: Record<string, number> = {}
    outcomes.forEach((r) => (counts[r.outcome] = (counts[r.outcome] || 0) + 1))
    await db
      .update(runs)
      .set({
        status: counts.deferred || counts.held ? 'partial' : 'succeeded',
        finishedAt: now(),
        heartbeat: now(),
        counts
      })
      .where(eq(runs.id, run.id))
    return true
  } catch (error) {
    log(runFailureLog(runId, stage, error))
    if (runId) {
      // Only static, sanitized error messages enter history; provider errors may contain credentials.
      const rows = await db
        .select({ outcome: messages.outcome })
        .from(messages)
        .where(eq(messages.runId, runId))
      const counts: Record<string, number> = {}
      rows.forEach((r) => (counts[r.outcome] = (counts[r.outcome] || 0) + 1))
      await db
        .update(runs)
        .set({
          status: rows.some((r) =>
            ['moved', 'uncertain', 'pending'].includes(r.outcome)
          )
            ? 'partial'
            : 'failed',
          error: describeRunFailure(error, stage),
          finishedAt: now(),
          counts
        })
        .where(eq(runs.id, runId))
    }
    return !!runId
  } finally {
    await mailbox?.close().catch(() => {})
    if (acquired) await lock`select pg_advisory_unlock(8104616)`.catch(() => {})
    lock.release()
  }
}
