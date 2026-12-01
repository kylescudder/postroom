import { test, expect } from 'bun:test'
import { mailPlan } from '../src/server/mail-plan'
import { ruleInput, type Rule } from '../src/lib/rules'
const rule = (match: unknown, keepWhen?: unknown): Rule => ({
  id: 'plan',
  revision: 1,
  updatedAt: '2026-12-01',
  ...ruleInput.parse({
    name: 'Plan',
    kind: 'conditions',
    enabled: true,
    destination: 'INBOX/Events',
    match,
    keepWhen
  })
})
test('arbitrary headers and snippet retrieval come from persisted conditions', () => {
  const plan = mailPlan([
    rule(
      {
        all: [
          { field: 'from', op: 'equals', value: 'events@example.test' },
          {
            field: 'header',
            header: 'X-Category',
            op: 'equals',
            value: 'routine'
          }
        ]
      },
      { field: 'snippet', op: 'contains', value: 'action required' }
    )
  ])
  expect(plan.queries).toEqual([{ from: 'events@example.test' }])
  expect(plan.headers).toContain('x-category')
  expect(plan.needsSnippet).toBe(true)
})
test('OR and negation discovery never exclude a potentially matching message', () => {
  expect(
    mailPlan([
      rule({
        any: [
          { field: 'subject', op: 'contains', value: 'Notice' },
          { field: 'header', header: 'X-Event', op: 'equals', value: 'notice' }
        ]
      })
    ]).queries
  ).toEqual([
    { or: [{ subject: 'Notice' }, { header: { 'X-Event': 'notice' } }] }
  ])
  expect(
    mailPlan([
      rule({
        any: [
          { field: 'subject', op: 'contains', value: 'Notice' },
          { not: { field: 'subject', op: 'contains', value: 'Other' } }
        ]
      })
    ]).queries
  ).toEqual([{ all: true }])
  expect(
    mailPlan([
      rule({ field: 'subject', op: 'matches', value: '^Build [0-9]+$' })
    ]).queries
  ).toEqual([{ all: true }])
})
