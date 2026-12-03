import { expect, test, beforeEach } from 'bun:test'
import { sql } from '../src/server/db'
import {
  saveRule,
  listRules,
  history,
  queueRun,
  getRun
} from '../src/server/store'
import { ruleInput } from '../src/lib/rules'
import { drainOne } from '../src/server/runner'
import type { Mailbox } from '../src/server/mailbox'
if (
  !process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL
)
  throw new Error('Use bun run test with a disposable database')
beforeEach(async () => {
  await sql`truncate move_attempts,run_messages,runs,rule_revisions,rules cascade`
  process.env.MAIL_MOVES_ENABLED = 'false'
})
const definition = () =>
  ruleInput.parse({
    name: 'Receipts',
    kind: 'sender',
    value: 'receipts@example.test',
    destination: 'INBOX/Receipts',
    enabled: true
  })
test('edits preserve old revisions and reject stale writes', async () => {
  const first = await saveRule(definition(), 'operator')
  await saveRule(
    { ...definition(), name: 'Monthly receipts' },
    'operator',
    first.id,
    first.revision
  )
  await expect(
    saveRule(
      { ...definition(), name: 'Stale' },
      'operator',
      first.id,
      first.revision
    )
  ).rejects.toThrow('changed')
  expect((await listRules())[0].name).toBe('Monthly receipts')
  expect((await history(first.id)).map((r) => r.definition.name)).toEqual([
    'Monthly receipts',
    'Receipts'
  ])
})
function fixture(fail = false) {
  let moved = false
  let moveCalls = 0
  const mailbox: Mailbox = {
    async open() {},
    async discover() {
      return moved
        ? []
        : [
            {
              uid: '10',
              uidValidity: '900',
              from: 'receipts@example.test',
              subject: 'Your monthly receipt',
              date: '2026-12-01T10:00:00Z'
            }
          ]
    },
    async exists() {
      return !moved
    },
    async move() {
      moveCalls++
      if (fail) throw new Error('Lost connection password=NEVER_LOG_ME')
      moved = true
      return { destinationUid: '44' }
    },
    async close() {}
  }
  return { mailbox, calls: () => moveCalls }
}
test('a dry run records proposed moves without touching mail and freezes its rule revision', async () => {
  const rule = await saveRule(definition(), 'operator')
  const run = await queueRun('dry_run', 'test')
  await saveRule(
    { ...definition(), destination: 'INBOX/New' },
    'operator',
    rule.id,
    rule.revision
  )
  const mail = fixture()
  await drainOne(() => mail.mailbox)
  const detail = await getRun(run.id)
  expect(detail.status).toBe('succeeded')
  expect(detail.messages[0].outcome).toBe('would_move')
  expect(detail.messages[0].decision.destination).toBe('INBOX/Receipts')
  expect(detail.snapshot[0].revision).toBe(1)
  expect(mail.calls()).toBe(0)
})
test('live moves require operator enablement and confirm source removal', async () => {
  await saveRule(definition(), 'operator')
  await expect(queueRun('live', 'test')).rejects.toThrow('disabled')
  process.env.MAIL_MOVES_ENABLED = 'true'
  const run = await queueRun('live', 'test')
  const mail = fixture()
  await drainOne(() => mail.mailbox)
  const detail = await getRun(run.id)
  expect(detail.status).toBe('succeeded')
  expect(detail.counts).toEqual({ moved: 1 })
  expect(mail.calls()).toBe(1)
  expect(detail.messages[0].destinationUid).toBe('44')
})
test('an uncertain move is visible, sanitized and blocks later live runs', async () => {
  process.env.MAIL_MOVES_ENABLED = 'true'
  await saveRule(definition(), 'operator')
  const run = await queueRun('live', 'test')
  const mail = fixture(true)
  await drainOne(() => mail.mailbox)
  const failed = await getRun(run.id)
  expect(failed.status).toBe('partial')
  expect(failed.messages[0].outcome).toBe('uncertain')
  expect(JSON.stringify(failed)).not.toContain('NEVER_LOG_ME')
  const next = await queueRun('live', 'test')
  const nextMail = fixture()
  await drainOne(() => nextMail.mailbox)
  expect((await getRun(next.id)).status).toBe('failed')
  expect(nextMail.calls()).toBe(0)
})
test('a second worker cannot process the same mailbox concurrently', async () => {
  await saveRule(definition(), 'operator')
  const run = await queueRun('dry_run', 'test')
  let release!: () => void
  let opened!: () => void
  const ready = new Promise<void>((r) => {
    opened = r
  })
  const gate = new Promise<void>((r) => {
    release = r
  })
  const mail = fixture()
  mail.mailbox.open = async () => {
    opened()
    await gate
  }
  const first = drainOne(() => mail.mailbox)
  await ready
  expect(await drainOne(() => fixture().mailbox)).toBe(false)
  release()
  await first
  expect((await getRun(run.id)).messages).toHaveLength(1)
})

test('a MOVE without a successful reconciliation stays uncertain', async () => {
  process.env.MAIL_MOVES_ENABLED = 'true'
  await saveRule(definition(), 'operator')
  const run = await queueRun('live', 'test')
  const mail = fixture()
  let checks = 0
  mail.mailbox.exists = async () => {
    checks++
    if (checks === 1) return true
    throw new Error('Connection lost during reconciliation')
  }
  await drainOne(() => mail.mailbox)
  const detail = await getRun(run.id)
  expect(detail.status).toBe('partial')
  expect(detail.messages[0].outcome).toBe('uncertain')
  expect(detail.counts.moved).toBeUndefined()
})

test('new condition-based rules persist and drive the worker without processor changes', async () => {
  const rule = await saveRule(
    ruleInput.parse({
      name: 'Data-defined notice',
      kind: 'conditions',
      enabled: true,
      destination: 'INBOX/Receipts',
      match: {
        all: [
          { field: 'fromDomain', op: 'equals', value: 'example.test' },
          { field: 'subject', op: 'matches', value: '^Your monthly receipt$' }
        ]
      }
    }),
    'operator'
  )
  expect((await listRules())[0].match).toEqual(rule.match)
  const run = await queueRun('dry_run', 'test')
  await drainOne(() => fixture().mailbox)
  expect((await getRun(run.id)).counts).toEqual({ would_move: 1 })
})
test('unsupported legacy policies are paused and private imports preserve their previous revisions', async () => {
  const { importRules } = await import('../src/server/store')
  const first = await saveRule(definition(), 'operator')
  await sql`update rules set definition = definition || '{"kind":"retired_policy_type","enabled":true}'::jsonb where id=${first.id}`
  const quarantined = (await listRules())[0]
  expect(quarantined.migrationRequired).toBe(true)
  expect(quarantined.enabled).toBe(false)
  await expect(queueRun('dry_run', 'test')).rejects.toThrow(
    'Enable at least one'
  )
  await importRules([
    {
      ...definition(),
      kind: 'conditions',
      match: { field: 'from', op: 'equals', value: 'receipts@example.test' }
    }
  ])
  const imported = (await listRules())[0]
  expect(imported.id).toBe(first.id)
  expect(imported.enabled).toBe(false)
  expect(imported.revision).toBe(2)
  expect((await history(first.id))[1].definition).toEqual(definition())
})

test('automatic mailbox runs coalesce queued bursts and skip paused rules', async () => {
  const { queueMailboxRun, listRuns } = await import('../src/server/store')
  expect(await queueMailboxRun()).toBeUndefined()
  await saveRule(definition(), 'operator')
  const queued = await Promise.all([
    queueMailboxRun(),
    queueMailboxRun(),
    queueMailboxRun()
  ])
  expect(new Set(queued.map((run) => run?.id)).size).toBe(1)
  expect((await listRuns()).length).toBe(1)
  expect(queued[0]?.mode).toBe('dry_run')
  expect(queued[0]?.trigger).toBe('imap')
  await drainOne(() => fixture().mailbox)
  process.env.MAIL_MOVES_ENABLED = 'true'
  const next = await queueMailboxRun()
  expect(next?.id).not.toBe(queued[0]?.id)
  expect(next?.mode).toBe('live')
})

test('mail arriving during a sweep can queue only one successor', async () => {
  const { queueMailboxRun, listRuns } = await import('../src/server/store')
  await saveRule(definition(), 'operator')
  const first = await queueMailboxRun()
  let release!: () => void
  let opened!: () => void
  const ready = new Promise<void>((resolve) => {
    opened = resolve
  })
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const mail = fixture()
  mail.mailbox.open = async () => {
    opened()
    await gate
  }
  const running = drainOne(() => mail.mailbox)
  await ready
  try {
    const followup = await queueMailboxRun()
    expect(followup?.id).not.toBe(first?.id)
    expect((await queueMailboxRun())?.id).toBe(followup?.id)
    expect((await listRuns()).map((run) => run.status).sort()).toEqual([
      'queued',
      'running'
    ])
  } finally {
    release()
    await running
  }
  await drainOne(() => fixture().mailbox)
  expect((await listRuns()).every((run) => run.status === 'succeeded')).toBe(
    true
  )
})
