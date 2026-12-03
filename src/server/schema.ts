import {
  pgTable,
  uuid,
  text,
  integer,
  boolean,
  timestamp,
  jsonb,
  uniqueIndex
} from 'drizzle-orm/pg-core'
import type { RuleDefinition, Rule, Decision } from '../lib/rules'
const time = (name: string) =>
  timestamp(name, { withTimezone: true, mode: 'string' })
export const rules = pgTable('rules', {
  id: uuid('id').defaultRandom().primaryKey(),
  revision: integer('revision').notNull().default(1),
  definition: jsonb('definition').$type<RuleDefinition>().notNull(),
  retired: boolean('retired').notNull().default(false),
  updatedAt: time('updated_at').defaultNow().notNull()
})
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
export const runs = pgTable('runs', {
  id: uuid('id').defaultRandom().primaryKey(),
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
  counts: jsonb('counts').$type<Record<string, number>>().notNull().default({})
})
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
    error: text('error')
  },
  (t) => [uniqueIndex('run_message_unique').on(t.runId, t.uidValidity, t.uid)]
)
export const attempts = pgTable('move_attempts', {
  id: uuid('id').defaultRandom().primaryKey(),
  messageId: uuid('message_id')
    .notNull()
    .references(() => messages.id),
  status: text('status').notNull().default('pending'),
  createdAt: time('created_at').defaultNow().notNull(),
  finishedAt: time('finished_at'),
  completion: jsonb('completion').$type<{
    destinationUid?: string
    destinationUidValidity?: string
  }>()
})

export * from './auth-schema'
export * from './profile-schema'
