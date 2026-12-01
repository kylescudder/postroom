import { expect, test } from 'bun:test'
import { evaluate } from '../src/server/evaluator'
import { ruleInput, type Mail, type Rule } from '../src/lib/rules'
const rule: Rule = {
  id: 'r1',
  revision: 1,
  updatedAt: '2026-12-01',
  ...ruleInput.parse({
    name: 'Bills',
    kind: 'sender',
    value: 'billing@example.com',
    destination: 'INBOX/Receipts',
    enabled: true,
    replyDomain: 'example.com'
  })
}
const mail: Mail = {
  uid: '12',
  uidValidity: '1',
  from: 'billing@example.com',
  subject: 'Your invoice',
  date: '2026-12-01T10:00:00Z'
}
test('an exact sender moves but a lookalike and unrelated reply-to stay', () => {
  expect(evaluate(mail, [rule]).action).toBe('move')
  expect(
    evaluate({ ...mail, from: 'billing@example.com.evil.test' }, [rule]).action
  ).toBe('keep')
  expect(evaluate({ ...mail, replyTo: 'fraud@evil.test' }, [rule]).action).toBe(
    'keep'
  )
})
test('exceptions and conflicting destinations keep messages in the inbox', () => {
  expect(evaluate(mail, [{ ...rule, keepSubjects: ['invoice'] }]).action).toBe(
    'keep'
  )
  expect(
    evaluate(mail, [rule, { ...rule, id: 'r2', destination: 'INBOX/Other' }])
      .reason
  ).toContain('conflicting')
  expect(
    evaluate(mail, [rule, { ...rule, id: 'r2', keepSubjects: ['invoice'] }])
      .action
  ).toBe('keep')
  expect(evaluate(mail, [rule, { ...rule, id: 'r2' }]).rules).toEqual([
    'r1',
    'r2'
  ])
})
test('disabled rules, malformed headers and domain near-matches do not move', () => {
  expect(evaluate(mail, [{ ...rule, enabled: false }]).action).toBe('keep')
  expect(evaluate({ ...mail, date: '' }, [rule]).action).toBe('keep')
  expect(evaluate({ ...mail, malformed: true }, [rule]).action).toBe('keep')
  const domainRule = { ...rule, kind: 'domain' as const, value: 'example.com' }
  expect(evaluate(mail, [domainRule]).action).toBe('move')
  expect(
    evaluate({ ...mail, from: 'billing@sub.example.com' }, [domainRule]).action
  ).toBe('keep')
})
test('Exact subjects retain meaningful whitespace', () => {
  const statement = {
    ...rule,
    kind: 'subject' as const,
    value: 'Example -  Monthly Statement',
    replyDomain: ''
  }
  expect(
    evaluate({ ...mail, subject: statement.value }, [statement]).action
  ).toBe('move')
  expect(
    evaluate({ ...mail, subject: statement.value.replace('  ', ' ') }, [
      statement
    ]).action
  ).toBe('keep')
})
