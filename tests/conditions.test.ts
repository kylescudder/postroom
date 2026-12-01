import { test, expect } from 'bun:test'
import { ruleInput, type Mail, type Rule } from '../src/lib/rules'
import { evaluate } from '../src/server/evaluator'
const mail: Mail = {
  uid: '1',
  uidValidity: '9',
  from: 'alerts@dispatch.example.test',
  subject: 'Build 42 failed',
  date: '2026-12-01T10:00:00Z',
  headers: { 'x-event-type': ['build.failed'] }
}
test('a new sender and arbitrary event header can be processed entirely from rule data', () => {
  const rule: Rule = {
    id: 'data-only',
    revision: 1,
    updatedAt: '2026-12-01',
    ...ruleInput.parse({
      name: 'Build events',
      kind: 'conditions',
      destination: 'INBOX/Builds',
      enabled: true,
      match: {
        all: [
          {
            field: 'from',
            op: 'equals',
            value: 'alerts@dispatch.example.test'
          },
          {
            field: 'header',
            header: 'x-event-type',
            op: 'equals',
            value: 'build.failed'
          }
        ]
      }
    })
  }
  expect(evaluate(mail, [rule]).action).toBe('move')
  expect(
    evaluate({ ...mail, headers: { 'x-event-type': ['account.updated'] } }, [
      rule
    ]).action
  ).toBe('keep')
})
function custom(match: unknown, keepWhen?: unknown): Rule {
  return {
    id: 'custom',
    revision: 1,
    updatedAt: '2026-12-01',
    ...ruleInput.parse({
      name: 'Custom',
      kind: 'conditions',
      destination: 'INBOX/Events',
      enabled: true,
      match,
      keepWhen
    })
  }
}
test('AND, OR and NOT compose without treating missing evidence as permission', () => {
  const rule = custom({
    all: [
      {
        any: [
          { field: 'fromDomain', op: 'equals', value: 'dispatch.example.test' },
          { field: 'fromDomain', op: 'equals', value: 'second.example.test' }
        ]
      },
      { not: { field: 'subject', op: 'contains', value: 'account' } }
    ]
  })
  expect(evaluate(mail, [rule]).action).toBe('move')
  expect(
    evaluate({ ...mail, subject: 'Account needs attention' }, [rule]).action
  ).toBe('keep')
  const missing = custom({
    not: { field: 'header', header: 'x-approval', op: 'equals', value: 'no' }
  })
  expect(evaluate(mail, [missing]).action).toBe('keep')
  expect(
    evaluate({ ...mail, headers: { 'x-approval': ['yes'] } }, [missing]).action
  ).toBe('move')
  expect(
    evaluate({ ...mail, headers: { 'x-approval': ['yes', 'no'] } }, [missing])
      .action
  ).toBe('keep')
})
test('condition-based keep exceptions override moves and remain conservative when uncertain', () => {
  const rule = custom(
    { field: 'fromDomain', op: 'domain', value: 'example.test' },
    {
      any: [
        { field: 'subject', op: 'contains', value: 'password' },
        {
          all: [
            { field: 'header', header: 'x-action', op: 'exists' },
            {
              field: 'header',
              header: 'x-action',
              op: 'equals',
              value: 'required'
            }
          ]
        }
      ]
    }
  )
  expect(evaluate(mail, [rule]).action).toBe('move')
  expect(evaluate({ ...mail, subject: 'Reset password' }, [rule]).action).toBe(
    'keep'
  )
  expect(
    evaluate({ ...mail, headers: { 'x-action': ['required'] } }, [rule]).action
  ).toBe('keep')
  expect(evaluate({ ...mail, headers: undefined }, [rule]).action).toBe('keep')
})
test('patterns use bounded RE2 matching rather than executable expressions', () => {
  const rule = custom({
    field: 'subject',
    op: 'matches',
    value: '^Build [0-9]+ failed$'
  })
  expect(evaluate(mail, [rule]).action).toBe('move')
  expect(
    evaluate({ ...mail, subject: 'Build many failed' }, [rule]).action
  ).toBe('keep')
  expect(
    evaluate({ ...mail, subject: 'Build 42 succeeded' }, [rule]).action
  ).toBe('keep')
  expect(() =>
    custom({ field: 'subject', op: 'matches', value: '(?=unsafe)unsafe' })
  ).toThrow()
  expect(() => custom({ all: [] })).toThrow()
  expect(() =>
    custom({ field: 'header', header: 'X-Test\r\nOther', op: 'exists' })
  ).toThrow()
  let deep: unknown = { field: 'from', op: 'exists' }
  for (let i = 0; i < 12; i++) deep = { not: deep }
  expect(() => custom(deep)).toThrow()
})
test('snippet predicates request evidence and keep missing data uncertain', () => {
  const rule = custom({
    field: 'snippet',
    op: 'contains',
    value: 'routine notice'
  })
  expect(evaluate(mail, [rule]).action).toBe('keep')
  expect(
    evaluate({ ...mail, snippet: 'This is a routine notice.' }, [rule]).action
  ).toBe('move')
})

test('a malformed multi-at sender cannot masquerade as the configured domain', () => {
  const rule = custom({
    field: 'fromDomain',
    op: 'equals',
    value: 'example.test'
  })
  expect(
    evaluate({ ...mail, from: 'account@example.test@elsewhere.test' }, [rule])
      .action
  ).toBe('keep')
})
