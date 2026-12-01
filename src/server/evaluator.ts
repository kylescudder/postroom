import { RE2JS } from 're2js'
import { ruleInput, type Decision, type Mail, type Rule } from '../lib/rules'
import type { Condition, Predicate } from '../lib/conditions'
type Truth = boolean | 'unknown'
const domain = (address: string) =>
  address.includes('@')
    ? address.slice(address.lastIndexOf('@') + 1).toLowerCase()
    : ''
const patterns = new Map<string, RE2JS>()
function predicate(mail: Mail, p: Predicate): Truth {
  let values: string[] | undefined
  switch (p.field) {
    case 'from':
      values = [mail.from]
      break
    case 'fromDomain':
      values = [domain(mail.from)]
      break
    case 'replyTo':
      values = mail.replyTo ? [mail.replyTo] : []
      break
    case 'replyToDomain':
      values = mail.replyTo ? [domain(mail.replyTo)] : []
      break
    case 'subject':
      values = [mail.subject]
      break
    case 'snippet':
      values = mail.snippet === undefined ? undefined : [mail.snippet]
      break
    case 'header':
      values = mail.headers
        ? mail.headers[p.header!.toLowerCase()] || []
        : undefined
      break
  }
  if (values === undefined) return 'unknown'
  if (p.op === 'exists')
    return values.length > 0 && values.some((v) => v.length > 0)
  if (values.length !== 1 || !values[0]) return 'unknown'
  const raw = values[0]
  if (raw.length > 16384) return 'unknown'
  const sensitive = p.caseSensitive === true
  const value = sensitive ? raw : raw.toLowerCase(),
    expected = sensitive ? p.value || '' : (p.value || '').toLowerCase()
  switch (p.op) {
    case 'equals':
      return value === expected
    case 'contains':
      return value.includes(expected)
    case 'starts_with':
      return value.startsWith(expected)
    case 'ends_with':
      return value.endsWith(expected)
    case 'domain':
      return (
        value.toLowerCase() === expected.toLowerCase() ||
        value.toLowerCase().endsWith('.' + expected.toLowerCase())
      )
    case 'same_as_sender_domain':
      return value.toLowerCase() === domain(mail.from)
    case 'matches': {
      const key = (sensitive ? 's:' : 'i:') + p.value
      try {
        let pattern = patterns.get(key)
        if (!pattern) {
          pattern = RE2JS.compile(
            p.value!,
            sensitive ? 0 : RE2JS.CASE_INSENSITIVE
          )
          if (patterns.size >= 256) patterns.clear()
          patterns.set(key, pattern)
        }
        return pattern.matcher(raw).find()
      } catch {
        return 'unknown'
      }
    }
  }
}
export function testCondition(mail: Mail, condition: Condition): Truth {
  if ('all' in condition) {
    const results = condition.all.map((c) => testCondition(mail, c))
    return results.includes(false)
      ? false
      : results.includes('unknown')
        ? 'unknown'
        : true
  }
  if ('any' in condition) {
    const results = condition.any.map((c) => testCondition(mail, c))
    return results.includes(true)
      ? true
      : results.includes('unknown')
        ? 'unknown'
        : false
  }
  if ('not' in condition) {
    const value = testCondition(mail, condition.not)
    return value === 'unknown' ? 'unknown' : !value
  }
  return predicate(mail, condition)
}
function match(mail: Mail, rule: Rule): Truth {
  if (rule.kind === 'conditions') return testCondition(mail, rule.match!)
  if (rule.kind === 'sender')
    return mail.from.toLowerCase() === rule.value.toLowerCase()
  if (rule.kind === 'domain')
    return domain(mail.from) === rule.value.toLowerCase()
  return mail.subject === rule.value
}
export function evaluate(mail: Mail, rules: Rule[]): Decision {
  const active = rules.filter((r) => r.enabled)
  if (active.some((r) => !ruleInput.safeParse(r).success))
    return {
      action: 'keep',
      rules: active.map((r) => r.id),
      reason: 'Rule configuration requires migration or repair'
    }
  const matched = active
    .map((rule) => ({ rule, result: match(mail, rule) }))
    .filter((r) => r.result !== false)
  const ids = matched.map((r) => r.rule.id)
  const keep = (reason: string): Decision => ({
    action: 'keep',
    reason,
    rules: ids
  })
  if (!matched.length) return keep('No matching rule')
  if (
    mail.malformed ||
    !mail.from ||
    !mail.subject ||
    !mail.date ||
    !Number.isFinite(Date.parse(mail.date))
  )
    return keep('Required message headers are missing or malformed')
  if (matched.some((r) => r.result === 'unknown'))
    return keep('Required condition evidence is missing or ambiguous')
  for (const { rule } of matched) {
    if (
      rule.replyDomain &&
      mail.replyTo &&
      domain(mail.replyTo) !== rule.replyDomain.toLowerCase()
    )
      return keep('Reply-to domain does not match the rule')
    if (
      rule.subjectContains &&
      !mail.subject.toLowerCase().includes(rule.subjectContains.toLowerCase())
    )
      return keep('Required subject text is missing')
    if (
      rule.keepSubjects.some((s) =>
        mail.subject.toLowerCase().includes(s.toLowerCase())
      )
    )
      return keep('Matches a keep exception')
    if (rule.keepWhen) {
      const result = testCondition(mail, rule.keepWhen)
      if (result === 'unknown')
        return keep('Keep exception evidence is missing or ambiguous')
      if (result) return keep('Matches a keep exception')
    }
  }
  const destinations = new Set(matched.map((r) => r.rule.destination))
  if (destinations.size !== 1)
    return keep('Rules specify conflicting destinations')
  return {
    action: 'move',
    reason: 'Matches rule conditions',
    rules: ids,
    destination: matched[0].rule.destination
  }
}
