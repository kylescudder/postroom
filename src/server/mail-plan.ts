import type { SearchObject } from 'imapflow'
import type { Condition } from '../lib/conditions'
import { visitConditions } from '../lib/conditions'
import type { Rule } from '../lib/rules'
function search(condition: Condition): SearchObject {
  if ('not' in condition) return { all: true }
  if ('any' in condition) {
    const options = condition.any.map(search)
    return options.some((o) => o.all) ? { all: true } : { or: options }
  }
  if ('all' in condition)
    return condition.all.map(search).find((q) => !q.all) || { all: true }
  if (!['equals', 'contains'].includes(condition.op)) return { all: true }
  if (condition.field === 'from' || condition.field === 'fromDomain')
    return { from: condition.value }
  if (condition.field === 'subject') return { subject: condition.value }
  if (condition.field === 'header')
    return { header: { [condition.header!]: condition.value! } }
  return { all: true }
}
export function mailPlan(rules: Rule[]) {
  const enabled = rules.filter((r) => r.enabled)
  const headers = new Set(['from', 'subject', 'date', 'reply-to', 'message-id'])
  let needsSnippet = false
  for (const rule of enabled)
    for (const condition of [rule.match, rule.keepWhen])
      if (condition)
        visitConditions(condition, (p) => {
          if (p.field === 'header') headers.add(p.header!.toLowerCase())
          if (p.field === 'snippet') needsSnippet = true
        })
  if (needsSnippet) {
    headers.add('content-type')
    headers.add('content-transfer-encoding')
  }
  const queries = enabled.map((rule) =>
    rule.kind === 'conditions'
      ? search(rule.match!)
      : rule.kind === 'subject'
        ? { subject: rule.value }
        : { from: rule.value }
  )
  return { queries, headers: [...headers], needsSnippet }
}
