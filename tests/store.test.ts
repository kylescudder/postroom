import { expect, test, beforeEach } from 'bun:test'
import { randomBytes, randomUUID } from 'node:crypto'
import { sql, db } from '../src/server/db'
import {
  saveRule,
  listRules,
  history,
  queueRun,
  getRun,
  listRuns,
  saveAccount,
  listAccounts,
  deleteAccount,
  loadMailboxConfig,
  listFailures,
  queueMailboxRun,
  queueScheduledRuns,
  importRules,
  assignUnownedRules
} from '../src/server/store'
import { authUser, rules, runs } from '../src/server/schema'
import { ruleInput } from '../src/lib/rules'
import { drainOne } from '../src/server/runner'
import { listReviews } from '../src/server/move-review'
import {
  MailboxError,
  missingFolderMessage,
  type Mailbox,
  type MailboxConfig
} from '../src/server/mailbox'
if (
  !process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL
)
  throw new Error('Use bun run test with a disposable database')
process.env.MAILBOX_ENCRYPTION_KEY = randomBytes(32).toString('base64')

let alice: string
let bob: string
let inbox: string
async function user(name: string) {
  const id = randomUUID()
  await db.insert(authUser).values({
    id,
    name,
    email: name.toLowerCase() + '@example.test',
    emailVerified: true
  })
  return id
}
const account = async (owner: string, name = 'Personal') =>
  (
    await saveAccount(
      {
        name,
        host: 'imap.example.test',
        port: 993,
        username: name.toLowerCase() + '@example.test',
        password: 'pw-' + name + '-NEVER_SHOW'
      },
      owner
    )
  ).id
beforeEach(async () => {
  await sql`truncate move_attempts,run_messages,runs,rule_revisions,rules,mail_accounts,auth_user cascade`
  process.env.MAIL_MOVES_ENABLED = 'false'
  alice = await user('Alice')
  bob = await user('Bob')
  inbox = await account(alice)
})
const definition = (accountIds = [inbox]) =>
  ruleInput.parse({
    name: 'Receipts',
    kind: 'sender',
    value: 'receipts@example.test',
    destination: 'INBOX/Receipts',
    accountIds,
    enabled: true
  })
const first = async <T>(runs: Promise<T[]>) => (await runs)[0]
test('history pages past 100 runs without skipping ties or including another owner', async () => {
  const row = {
    userId: alice,
    createdAt: '2026-06-01T11:00:00Z',
    mode: 'dry_run' as const,
    trigger: 'manual'
  }
  const inserted = await db
    .insert(runs)
    .values(Array(103).fill(row))
    .returning({ id: runs.id })
  await db.insert(runs).values({ ...row, userId: bob })
  const ids: string[] = []
  for (let page = 0; page < 3; page++) {
    const batch = await listRuns(alice, { before: ids.at(-1) })
    expect(batch.length).toBe(page === 2 ? 3 : 50)
    ids.push(...batch.map((run) => run.id))
    // A new run between reads must not displace the next row.
    if (!page)
      await db
        .insert(runs)
        .values({ ...row, createdAt: '2026-06-02T00:00:00Z' })
  }
  expect(ids).toEqual(
    inserted
      .map((run) => run.id)
      .sort()
      .reverse()
  )
})

test('history includes the entire London calendar day when the clocks change', async () => {
  const rows = await db
    .insert(runs)
    .values(
      [
        '2026-10-24T22:59:59.999999Z',
        '2026-10-24T23:00:00Z',
        '2026-10-25T23:59:59.999999Z',
        '2026-10-26T00:00:00Z'
      ].map((createdAt) => ({
        userId: alice,
        mode: 'live' as const,
        trigger: 'schedule',
        createdAt
      }))
    )
    .returning()
  const day = '2026-10-25'
  expect(
    (await listRuns(alice, { from: day, to: day })).map((r) => r.id)
  ).toEqual([rows[2].id, rows[1].id])
  expect(await listRuns(alice, { from: day })).toHaveLength(3)
  expect(await listRuns(alice, { to: day })).toHaveLength(3)
})

test('history combines run filters and searches literal mailbox text, IDs and modes', async () => {
  const row = {
    userId: alice,
    accountName: 'Studio_100%',
    mode: 'dry_run' as const,
    trigger: 'imap',
    status: 'failed'
  }
  const [match] = await db
    .insert(runs)
    .values([
      row,
      { ...row, mode: 'live' },
      { ...row, status: 'succeeded' },
      { ...row, trigger: 'manual' },
      { ...row, accountName: 'Studio 1000' },
      { ...row, userId: bob }
    ])
    .returning()
  const result = await listRuns(alice, {
    q: 'STUDIO_100%',
    mode: 'dry_run',
    trigger: 'imap',
    status: 'failed'
  })
  expect(result.map((r) => r.id)).toEqual([match.id])
  expect(await listRuns(alice, { q: match.id.slice(0, 12) })).toHaveLength(1)
  expect(await listRuns(alice, { q: 'dry_run' })).toHaveLength(4)
  expect(await listRuns(alice, { q: 'succeeded' })).toHaveLength(1)
})

test('edits preserve old revisions and reject stale writes', async () => {
  const rule = await saveRule(definition(), alice)
  await saveRule(
    { ...definition(), name: 'Monthly receipts' },
    alice,
    rule.id,
    rule.revision
  )
  await expect(
    saveRule({ ...definition(), name: 'Stale' }, alice, rule.id, rule.revision)
  ).rejects.toThrow('changed')
  expect((await listRules(alice))[0].name).toBe('Monthly receipts')
  expect((await history(alice, rule.id)).map((r) => r.definition.name)).toEqual(
    ['Monthly receipts', 'Receipts']
  )
})
function fixture(fail = false) {
  let moved = false
  let moveCalls = 0
  const configs: MailboxConfig[] = []
  const mailbox: Mailbox = {
    async findMoved() {
      return undefined
    },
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
  const factory = (config: MailboxConfig) => {
    configs.push(config)
    return mailbox
  }
  return { mailbox, factory, configs, calls: () => moveCalls }
}
test('a dry run uses its own account, records proposed moves and freezes its rule revision', async () => {
  const rule = await saveRule(definition(), alice)
  const run = await first(queueRun(alice, 'dry_run', 'test'))
  expect(run.accountId).toBe(inbox)
  expect(run.accountName).toBe('Personal')
  await saveRule(
    { ...definition(), destination: 'INBOX/New' },
    alice,
    rule.id,
    rule.revision
  )
  const mail = fixture()
  await drainOne(mail.factory)
  const detail = await getRun(alice, run.id)
  expect(detail.status).toBe('succeeded')
  expect(detail.messages[0].outcome).toBe('would_move')
  expect(detail.messages[0].decision.destination).toBe('INBOX/Receipts')
  expect(detail.snapshot[0].revision).toBe(1)
  expect(mail.calls()).toBe(0)
  expect(mail.configs).toEqual([
    {
      host: 'imap.example.test',
      port: 993,
      username: 'personal@example.test',
      password: 'pw-Personal-NEVER_SHOW'
    }
  ])
})
test('live moves require operator enablement and confirm source removal', async () => {
  await saveRule(definition(), alice)
  await expect(queueRun(alice, 'live', 'test')).rejects.toThrow('disabled')
  process.env.MAIL_MOVES_ENABLED = 'true'
  const run = await first(queueRun(alice, 'live', 'test'))
  const mail = fixture()
  await drainOne(mail.factory)
  const detail = await getRun(alice, run.id)
  expect(detail.status).toBe('succeeded')
  expect(detail.counts).toEqual({ moved: 1 })
  expect(mail.calls()).toBe(1)
  expect(detail.messages[0].destinationUid).toBe('44')
})
test('an uncertain move holds only its message while unrelated mail keeps moving', async () => {
  process.env.MAIL_MOVES_ENABLED = 'true'
  const work = await account(alice, 'Work')
  await saveRule(definition([inbox, work]), alice)
  const run = await first(queueRun(alice, 'live', 'test', inbox))
  const lines: string[] = []
  await drainOne(fixture(true).factory, undefined, (l) => lines.push(l))
  const failed = await getRun(alice, run.id)
  expect(failed.status).toBe('partial')
  expect(failed.messages[0].outcome).toBe('uncertain')
  expect(failed.error).toContain('A move could not be confirmed')
  expect(JSON.stringify(failed)).not.toContain('NEVER_LOG_ME')
  expect(lines[0]).toContain('failed while moving messages: error=RunError')
  expect(lines[0]).toContain('cause=(error=Error')
  expect(lines[0]).not.toContain('NEVER_LOG_ME')
  const next = await first(queueRun(alice, 'live', 'test', inbox))
  const nextMail = fixture()
  const [original] = await nextMail.mailbox.discover([])
  nextMail.mailbox.discover = async () => [
    original,
    { ...original, uid: '11', subject: 'Another receipt' }
  ]
  const moved: string[] = []
  nextMail.mailbox.exists = async (uid) => !moved.includes(uid)
  nextMail.mailbox.move = async (uid) => {
    moved.push(uid)
    return {}
  }
  await drainOne(nextMail.factory)
  expect(moved).toEqual(['11'])
  const result = await getRun(alice, next.id)
  expect(result.status).toBe('partial')
  expect(result.counts).toEqual({ held: 1, moved: 1 })
  // The Problems page lists the held email once, with each run that skipped it.
  const [review] = await listReviews(alice)
  expect(review).toMatchObject({ runId: run.id, heldCount: 1 })
  expect(review.lastHeldAt).toBeTruthy()
  expect(result.messages.find((m) => m.outcome === 'held')?.heldBy).toBe(
    review.id
  )
  expect(await listReviews(bob)).toEqual([])
  const other = await first(queueRun(alice, 'live', 'test', work))
  const otherMail = fixture()
  await drainOne(otherMail.factory)
  expect((await getRun(alice, other.id)).status).toBe('succeeded')
  expect(otherMail.calls()).toBe(1)
  await expect(deleteAccount(alice, inbox)).rejects.toThrow()
})
test('problems list only the latest failed live sweep for each of the owner’s accounts', async () => {
  const work = await account(alice, 'Work')
  const theirs = await account(bob, 'Theirs')
  const at = (minutes: number) =>
    new Date(Date.UTC(2026, 11, 1, 9, minutes)).toISOString()
  const add = (
    userId: string,
    accountId: string,
    mode: 'live' | 'dry_run',
    status: string,
    minutes: number
  ) =>
    db
      .insert(runs)
      .values({
        userId,
        accountId,
        accountName: 'Name',
        mode,
        trigger: 'test',
        status,
        error: status === 'failed' ? 'The mail server timed out.' : null,
        createdAt: at(minutes)
      })
      .returning({ id: runs.id })
      .then(([run]) => run.id)
  // Inbox: failed, then fixed by a later sweep. A newer queued run is ignored.
  await add(alice, inbox, 'live', 'failed', 1)
  await add(alice, inbox, 'live', 'succeeded', 2)
  await add(alice, inbox, 'live', 'failed', 3)
  await add(alice, inbox, 'live', 'succeeded', 4)
  // Work: latest finished live sweep failed; failed previews never count.
  const failed = await add(alice, work, 'live', 'failed', 5)
  await add(alice, work, 'dry_run', 'failed', 6)
  await add(alice, work, 'live', 'queued', 7)
  await add(bob, theirs, 'live', 'failed', 8)
  const problems = await listFailures(alice)
  expect(problems.map((run) => run.id)).toEqual([failed])
  expect(problems[0].error).toBe('The mail server timed out.')
  expect((await listFailures(bob)).length).toBe(1)
})
test('a later live run reconciles a lost MOVE acknowledgement without retrying it', async () => {
  process.env.MAIL_MOVES_ENABLED = 'true'
  await saveRule(definition(), alice)
  const original = await first(queueRun(alice, 'live', 'test'))
  const lost = fixture(true)
  const [mail] = await lost.mailbox.discover([])
  lost.mailbox.discover = async () => [
    { ...mail, headers: { 'message-id': ['<receipt@example.test>'] } }
  ]
  await drainOne(lost.factory, undefined, () => {})
  const next = fixture()
  next.mailbox.discover = async () => []
  next.mailbox.findMoved = async (proof) => {
    expect(proof.destination).toBe('INBOX/Receipts')
    return { destinationUid: '53', destinationUidValidity: '88' }
  }
  await queueRun(alice, 'dry_run', 'test')
  await drainOne(next.factory)
  expect((await getRun(alice, original.id)).counts).toEqual({ uncertain: 1 })
  await queueRun(alice, 'live', 'test')
  await drainOne(next.factory)
  const detail = await getRun(alice, original.id)
  expect(detail.counts).toEqual({ moved: 1 })
  expect(detail.status).toBe('partial')
  expect(detail.messages[0]).toMatchObject({
    outcome: 'moved',
    destinationUid: '53'
  })
  expect(next.calls()).toBe(0)
})
test('only the owner can release a held move once, and only a subsequent live run may retry', async () => {
  const { listReviews, reviewMove } = await import('../src/server/move-review')
  process.env.MAIL_MOVES_ENABLED = 'true'
  await saveRule(definition(), alice)
  const run = await first(queueRun(alice, 'live', 'test'))
  const lost = fixture(true)
  await drainOne(lost.factory, undefined, () => {})
  const [review] = await listReviews(alice)
  expect(review).toMatchObject({
    accountName: 'Personal',
    subject: 'Your monthly receipt',
    destination: 'INBOX/Receipts',
    runId: run.id
  })
  expect(await listReviews(bob)).toEqual([])
  await expect(reviewMove(bob, review.id, 'owner_released')).rejects.toThrow(
    'not found'
  )
  const lock = await sql.reserve()
  try {
    await lock`select pg_advisory_lock(8104616)`
    await expect(
      reviewMove(alice, review.id, 'owner_released')
    ).rejects.toThrow('busy')
  } finally {
    await lock`select pg_advisory_unlock(8104616)`
    lock.release()
  }
  await reviewMove(alice, review.id, 'owner_released')
  expect(await listReviews(alice)).toEqual([])
  await expect(reviewMove(alice, review.id, 'owner_moved')).rejects.toThrow(
    'already'
  )
  expect((await getRun(alice, run.id)).counts).toEqual({ not_moved: 1 })
  expect(lost.calls()).toBe(1)
  await queueRun(alice, 'live', 'test')
  const next = fixture()
  await drainOne(next.factory)
  expect(next.calls()).toBe(1)
})
test('failed runs record the specific cause and log only sanitized error details', async () => {
  await saveRule(definition(), alice)
  const cases: [Partial<Mailbox>, string, string][] = [
    [
      {
        async open() {
          throw new MailboxError(
            'missing_folder',
            missingFolderMessage(
              ['INBOX/Receipts'],
              ['INBOX', 'INBOX.Receipts'],
              '.'
            )
          )
        }
      },
      'This mailbox names it "INBOX.Receipts"',
      'failed while opening the mailbox: error=MailboxError reason=missing_folder'
    ],
    [
      {
        async discover() {
          throw new MailboxError(
            'candidate_limit',
            '2001 messages matched the mail server search, more than the limit of 2000.'
          )
        }
      },
      'more than the limit of 2000',
      'failed while searching the inbox: error=MailboxError reason=candidate_limit'
    ],
    [
      {
        async discover() {
          const error = new Error(
            'LOGIN user password=NEVER_LOG_ME\nat fake (x:1:1)'
          ) as Error & Record<string, unknown>
          error.responseText = 'NEVER_LOG_ME'
          error.executedCommand = 'A1 LOGIN NEVER_LOG_ME'
          error.code = 'NEVER LOG ME'
          error.responseStatus = 'BAD'
          throw error
        }
      },
      'Run stopped unexpectedly while searching the inbox',
      'failed while searching the inbox: error=Error status=BAD'
    ],
    [
      {
        async open() {
          throw Object.assign(new Error('NEVER_LOG_ME'), {
            authenticationFailed: true
          })
        }
      },
      'rejected the username or password',
      'authFailed=true'
    ]
  ]
  for (const [override, history, logged] of cases) {
    const run = await first(queueRun(alice, 'dry_run', 'test'))
    const lines: string[] = []
    const mail = fixture()
    await drainOne(
      () => ({ ...mail.mailbox, ...override }),
      undefined,
      (l) => lines.push(l)
    )
    const detail = await getRun(alice, run.id)
    expect(detail.status).toBe('failed')
    expect(detail.error).toContain(history)
    expect(JSON.stringify(detail)).not.toContain('NEVER_LOG_ME')
    expect(lines).toHaveLength(1)
    expect(lines[0]).toStartWith(`Run ${run.id} failed while`)
    expect(lines[0]).toContain(logged)
    expect(lines[0]).not.toContain('NEVER')
    expect(lines[0]).not.toContain('Receipts')
  }
})

test('a second worker cannot process a mailbox concurrently', async () => {
  await saveRule(definition(), alice)
  const run = await first(queueRun(alice, 'dry_run', 'test'))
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
  const running = drainOne(mail.factory)
  await ready
  expect(await drainOne(fixture().factory)).toBe(false)
  release()
  await running
  expect((await getRun(alice, run.id)).messages).toHaveLength(1)
})

test('a MOVE without a successful reconciliation stays uncertain', async () => {
  process.env.MAIL_MOVES_ENABLED = 'true'
  await saveRule(definition(), alice)
  const run = await first(queueRun(alice, 'live', 'test'))
  const mail = fixture()
  let checks = 0
  mail.mailbox.exists = async () => {
    checks++
    if (checks === 1) return true
    throw new Error('Connection lost during reconciliation')
  }
  await drainOne(mail.factory)
  const detail = await getRun(alice, run.id)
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
      accountScope: 'all',
      match: {
        all: [
          { field: 'fromDomain', op: 'equals', value: 'example.test' },
          { field: 'subject', op: 'matches', value: '^Your monthly receipt$' }
        ]
      }
    }),
    alice
  )
  expect((await listRules(alice))[0].match).toEqual(rule.match)
  const run = await first(queueRun(alice, 'dry_run', 'test'))
  await drainOne(fixture().factory)
  expect((await getRun(alice, run.id)).counts).toEqual({ would_move: 1 })
})
test('unsupported legacy policies are paused and private imports preserve their previous revisions', async () => {
  const original = await saveRule(definition(), alice)
  await sql`update rules set definition = definition || '{"kind":"retired_policy_type","enabled":true}'::jsonb where id=${original.id}`
  const quarantined = (await listRules(alice))[0]
  expect(quarantined.migrationRequired).toBe(true)
  expect(quarantined.enabled).toBe(false)
  await expect(queueRun(alice, 'dry_run', 'test')).rejects.toThrow(
    'Enable at least one'
  )
  await importRules(
    [
      {
        ...definition(),
        kind: 'conditions',
        match: { field: 'from', op: 'equals', value: 'receipts@example.test' }
      }
    ],
    alice
  )
  const imported = (await listRules(alice))[0]
  expect(imported.id).toBe(original.id)
  expect(imported.enabled).toBe(false)
  expect(imported.revision).toBe(2)
  expect((await history(alice, original.id))[1].definition).toEqual(
    definition()
  )
  await expect(importRules([definition()], bob)).rejects.toThrow(
    'no longer exists'
  )
})

test('automatic mailbox runs coalesce per account and skip paused or unrelated rules', async () => {
  const work = await account(alice, 'Work')
  expect(await queueMailboxRun(inbox)).toBeUndefined()
  await saveRule(definition([inbox]), alice)
  expect(await queueMailboxRun(work)).toBeUndefined()
  const queued = await Promise.all([
    queueMailboxRun(inbox),
    queueMailboxRun(inbox),
    queueMailboxRun(inbox)
  ])
  expect(new Set(queued.map((run) => run?.id)).size).toBe(1)
  expect((await listRuns(alice)).length).toBe(1)
  expect(queued[0]?.mode).toBe('dry_run')
  expect(queued[0]?.trigger).toBe('imap')
  expect(queued[0]?.userId).toBe(alice)
  await drainOne(fixture().factory)
  process.env.MAIL_MOVES_ENABLED = 'true'
  const next = await queueMailboxRun(inbox)
  expect(next?.id).not.toBe(queued[0]?.id)
  expect(next?.mode).toBe('live')
})

test('mail arriving during a sweep can queue only one successor', async () => {
  await saveRule(definition(), alice)
  const firstRun = await queueMailboxRun(inbox)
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
  const running = drainOne(mail.factory)
  await ready
  try {
    const followup = await queueMailboxRun(inbox)
    expect(followup?.id).not.toBe(firstRun?.id)
    expect((await queueMailboxRun(inbox))?.id).toBe(followup?.id)
    expect((await listRuns(alice)).map((run) => run.status).sort()).toEqual([
      'queued',
      'running'
    ])
  } finally {
    release()
    await running
  }
  await drainOne(fixture().factory)
  expect(
    (await listRuns(alice)).every((run) => run.status === 'succeeded')
  ).toBe(true)
})

test('users only see and change their own accounts, rules and runs', async () => {
  const rule = await saveRule(definition(), alice)
  const run = await first(queueRun(alice, 'dry_run', 'test'))
  expect(await listRules(bob)).toEqual([])
  expect(await listRuns(bob)).toEqual([])
  expect(await listAccounts(bob)).toEqual([])
  await expect(getRun(bob, run.id)).rejects.toThrow('not found')
  await expect(history(bob, rule.id)).rejects.toThrow('not found')
  await expect(
    saveRule(
      { ...definition([]), name: 'Hijack', accountScope: 'all' },
      bob,
      rule.id,
      rule.revision
    )
  ).rejects.toThrow('changed')
  await expect(saveRule(definition([inbox]), bob)).rejects.toThrow(
    'no longer exists'
  )
  await expect(
    saveAccount(
      { name: 'Hijack', host: 'evil.example.test', username: 'x', revision: 1 },
      bob,
      inbox,
      1
    )
  ).rejects.toThrow('not found')
  await expect(deleteAccount(bob, inbox)).rejects.toThrow('not found')
  expect(await loadMailboxConfig(inbox, bob)).toBeUndefined()
  await expect(queueRun(bob, 'dry_run', 'test', inbox)).rejects.toThrow(
    'not found'
  )
  // Bob's own "all accounts" rule never reaches Alice's mailbox.
  const bobs = await account(bob, 'Bobs')
  await saveRule(
    { ...definition([]), name: 'Bob all', accountScope: 'all' },
    bob
  )
  const runs = await queueRun(bob, 'dry_run', 'test')
  expect(runs.map((r) => r.accountId)).toEqual([bobs])
  const alices = await queueMailboxRun(inbox)
  expect(alices?.userId).toBe(alice)
  expect(alices?.snapshot.map((r) => r.name)).toEqual(['Receipts'])
  expect((await listRules(alice))[0].name).toBe('Receipts')
})

test('mailbox passwords are sealed per account and never listed', async () => {
  const [row] = await sql`select secret from mail_accounts where id=${inbox}`
  expect(row.secret).toStartWith('v1.')
  expect(row.secret).not.toContain('NEVER_SHOW')
  expect(JSON.stringify(await listAccounts(alice))).not.toContain('v1.')
  expect((await loadMailboxConfig(inbox, alice))?.config.password).toBe(
    'pw-Personal-NEVER_SHOW'
  )
  const other = await account(bob, 'Other')
  await sql`update mail_accounts set secret=${row.secret} where id=${other}`
  await expect(loadMailboxConfig(other)).rejects.toThrow()
  const saved = (await listAccounts(alice))[0]
  const renamed = await saveAccount(
    {
      name: 'Home',
      host: saved.host,
      port: saved.port,
      username: saved.username
    },
    alice,
    inbox,
    saved.revision
  )
  expect(renamed.name).toBe('Home')
  expect((await loadMailboxConfig(inbox))?.config.password).toBe(
    'pw-Personal-NEVER_SHOW'
  )
  await expect(
    saveAccount({ name: 'No password', host: 'a.test', username: 'u' }, alice)
  ).rejects.toThrow('password')
})

test('rules need an explicit account choice and only reach chosen accounts', async () => {
  const work = await account(alice, 'Work')
  await expect(saveRule(definition([]), alice)).rejects.toThrow(
    'Choose which mail accounts'
  )
  await saveRule({ ...definition([]), name: 'Draft', enabled: false }, alice)
  await saveRule(definition([work]), alice)
  let runs = await queueRun(alice, 'dry_run', 'test')
  expect(runs.map((r) => r.accountName)).toEqual(['Work'])
  await sql`truncate runs cascade`
  await saveRule({ ...definition([]), name: 'All', accountScope: 'all' }, alice)
  runs = await queueRun(alice, 'dry_run', 'test')
  expect(runs.map((r) => r.accountName).sort()).toEqual(['Personal', 'Work'])
  const personal = runs.find((r) => r.accountId === inbox)!
  expect(personal.snapshot.map((r) => r.name)).toEqual(['All'])
  // The host timer queues one scheduled run per account with enabled rules.
  expect(await queueScheduledRuns('dry_run')).toBe(2)
  expect(await queueScheduledRuns('dry_run')).toBe(2)
  expect((await listRuns(alice)).length).toBe(4)
})

test('deleting an account is blocked while rules use it and keeps run history', async () => {
  const rule = await saveRule(definition(), alice)
  const run = await first(queueRun(alice, 'dry_run', 'test'))
  await drainOne(fixture().factory)
  await expect(deleteAccount(alice, inbox)).rejects.toThrow(
    'Remove this account'
  )
  await saveRule(
    { ...definition([]), enabled: false },
    alice,
    rule.id,
    rule.revision
  )
  await deleteAccount(alice, inbox)
  expect(await listAccounts(alice)).toEqual([])
  const kept = await getRun(alice, run.id)
  expect(kept.accountId).toBeNull()
  expect(kept.accountName).toBe('Personal')
})

test('runs for a removed account fail before any mailbox access', async () => {
  await saveRule({ ...definition([]), accountScope: 'all' }, alice)
  const run = await first(queueRun(alice, 'dry_run', 'test'))
  await sql`update runs set account_id = null where id=${run.id}`
  const mail = fixture()
  await drainOne(mail.factory)
  expect((await getRun(alice, run.id)).status).toBe('failed')
  expect(mail.configs).toHaveLength(0)
})

test('rules from before user scoping are assigned explicitly', async () => {
  await db
    .insert(rules)
    .values({ definition: { ...definition([]), enabled: false } })
  expect(await listRules(alice)).toEqual([])
  expect(await assignUnownedRules(alice, false)).toBe(1)
  expect(await listRules(alice)).toEqual([])
  expect(await assignUnownedRules(alice, true)).toBe(1)
  expect((await listRules(alice))[0].enabled).toBe(false)
  expect(await listRules(bob)).toEqual([])
})
