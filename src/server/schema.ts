import {
  pgTable,
  uuid,
  text,
  integer,
  boolean,
  timestamp,
  jsonb,
  uniqueIndex,
  index
} from 'drizzle-orm/pg-core'
import type { RuleDefinition, Rule, Decision } from '../lib/rules'
import { authUser } from './auth-schema'
const time = (name: string) =>
  timestamp(name, { withTimezone: true, mode: 'string' })
// Each signed-in user owns their mail accounts, rules and runs. Passwords are
// sealed (see mail-secret.ts) and never leave the server.
export const mailAccounts = pgTable(
  'mail_accounts',
  {
    id: uuid('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => authUser.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    host: text('host').notNull(),
    port: integer('port').notNull().default(993),
    username: text('username').notNull(),
    secret: text('secret').notNull(),
    revision: integer('revision').notNull().default(1),
    checkStatus: text('check_status')
      .$type<'unchecked' | 'ok' | 'failed'>()
      .notNull()
      .default('unchecked'),
    checkMessage: text('check_message'),
    checkedAt: time('checked_at'),
    listenerStatus: text('listener_status').$type<'listening' | 'retrying'>(),
    listenerAt: time('listener_at'),
    createdAt: time('created_at').defaultNow().notNull(),
    updatedAt: time('updated_at').defaultNow().notNull()
  },
  (t) => [index('mail_accounts_user').on(t.userId)]
)
export const rules = pgTable(
  'rules',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    // Null only for rules created before user scoping; assign with server/assign-rules.ts.
    userId: text('user_id').references(() => authUser.id),
    revision: integer('revision').notNull().default(1),
    definition: jsonb('definition').$type<RuleDefinition>().notNull(),
    retired: boolean('retired').notNull().default(false),
    updatedAt: time('updated_at').defaultNow().notNull()
  },
  (t) => [index('rules_user').on(t.userId)]
)
export const revisions = pgTable(
  'rule_revisions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ruleId: uuid('rule_id')
      .notNull()
      .references(() => rules.id),
    revision: integer('revision').notNull(),
    definition: jsonb('definition').$type<RuleDefinition>().notNull(),
    author: text('author').notNull(),
    createdAt: time('created_at').defaultNow().notNull()
  },
  (t) => [uniqueIndex('rule_revision_unique').on(t.ruleId, t.revision)]
)
export const runs = pgTable(
  'runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: text('user_id').references(() => authUser.id),
    accountId: uuid('account_id').references(() => mailAccounts.id, {
      onDelete: 'set null'
    }),
    accountName: text('account_name'),
    mode: text('mode').$type<'dry_run' | 'live'>().notNull(),
    trigger: text('trigger').notNull(),
    status: text('status').notNull().default('queued'),
    snapshot: jsonb('snapshot').$type<Rule[]>().notNull().default([]),
    sourceRevision: text('source_revision').notNull().default('development'),
    createdAt: time('created_at').defaultNow().notNull(),
    startedAt: time('started_at'),
    finishedAt: time('finished_at'),
    heartbeat: time('heartbeat'),
    error: text('error'),
    counts: jsonb('counts')
      .$type<Record<string, number>>()
      .notNull()
      .default({})
  },
  (t) => [
    index('runs_user_created').on(t.userId, t.createdAt),
    index('runs_account_status').on(t.accountId, t.status)
  ]
)
export const messages = pgTable(
  'run_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id),
    uidValidity: text('uid_validity').notNull(),
    uid: text('uid').notNull(),
    subject: text('subject'),
    date: text('date'),
    decision: jsonb('decision').$type<Decision>().notNull(),
    outcome: text('outcome').notNull(),
    destinationUid: text('destination_uid'),
    error: text('error'),
    // The unresolved move attempt that made a live run skip this message.
    heldBy: uuid('held_by')
  },
  (t) => [
    uniqueIndex('run_message_unique').on(t.runId, t.uidValidity, t.uid),
    index('run_messages_held_by').on(t.heldBy)
  ]
)
export const attempts = pgTable(
  'move_attempts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id),
    status: text('status').notNull().default('pending'),
    createdAt: time('created_at').defaultNow().notNull(),
    finishedAt: time('finished_at'),
    identityHash: text('identity_hash'),
    accountRevision: integer('account_revision'),
    checkedAt: time('checked_at'),
    resolvedAt: time('resolved_at'),
    resolution: text('resolution').$type<
      'automatic' | 'owner_moved' | 'owner_released'
    >(),
    completion: jsonb('completion').$type<{
      destinationUid?: string
      destinationUidValidity?: string
    }>()
  },
  (t) => [index('move_attempts_status').on(t.status)]
)

export * from './auth-schema'
export * from './profile-schema'
