import { z } from 'zod'
import { RE2JS } from 're2js'
export const conditionFields = [
  'from',
  'fromDomain',
  'replyTo',
  'replyToDomain',
  'subject',
  'header',
  'snippet'
] as const
export const conditionOperators = [
  'equals',
  'contains',
  'starts_with',
  'ends_with',
  'matches',
  'exists',
  'domain',
  'same_as_sender_domain'
] as const
export type Predicate = {
  field: (typeof conditionFields)[number]
  op: (typeof conditionOperators)[number]
  value?: string
  header?: string
  caseSensitive?: boolean
}
export type Condition =
  Predicate | { all: Condition[] } | { any: Condition[] } | { not: Condition }
const leaf = z
  .object({
    field: z.enum(conditionFields),
    op: z.enum(conditionOperators),
    value: z.string().max(500).optional(),
    header: z
      .string()
      .regex(/^[a-zA-Z0-9-]{1,80}$/, 'Enter a valid header name')
      .optional(),
    caseSensitive: z.boolean().optional()
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.field === 'header' && !v.header)
      ctx.addIssue({
        code: 'custom',
        message: 'Header conditions need a header name'
      })
    if (!['exists', 'same_as_sender_domain'].includes(v.op) && !v.value?.trim())
      ctx.addIssue({ code: 'custom', message: 'Enter a condition value' })
    if (
      ['domain', 'same_as_sender_domain'].includes(v.op) &&
      !['fromDomain', 'replyToDomain'].includes(v.field)
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Domain comparisons need a sender or reply-to domain field'
      })
    if (v.op === 'matches' && v.value)
      try {
        RE2JS.compile(v.value)
      } catch {
        ctx.addIssue({
          code: 'custom',
          message:
            'Enter a valid RE2 pattern (lookarounds and backreferences are unsupported)'
        })
      }
  })
const node: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    leaf,
    z.object({ all: z.array(node).min(1).max(32) }).strict(),
    z.object({ any: z.array(node).min(1).max(32) }).strict(),
    z.object({ not: node }).strict()
  ])
)
export const conditionInput = z.unknown().transform((raw, ctx): Condition => {
  const pending = [{ v: raw, depth: 0 }]
  let count = 0
  while (pending.length) {
    const { v, depth } = pending.pop()!
    if (++count > 128 || depth > 8) {
      ctx.addIssue({
        code: 'custom',
        message: 'Conditions must have at most 128 nodes and 8 nested levels'
      })
      return z.NEVER
    }
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>
      for (const key of ['all', 'any'])
        if (Array.isArray(o[key]))
          for (const c of o[key] as unknown[])
            pending.push({ v: c, depth: depth + 1 })
      if ('not' in o) pending.push({ v: o.not, depth: depth + 1 })
    }
  }
  const result = node.safeParse(raw)
  if (!result.success) {
    const messages: string[] = []
    function inspect(issues: readonly z.core.$ZodIssue[]) {
      for (const issue of issues) {
        if (issue.code === 'custom') messages.push(issue.message)
        if (issue.code === 'invalid_union')
          for (const group of issue.errors) inspect(group)
      }
    }
    inspect(result.error.issues)
    for (const message of new Set(
      messages.length
        ? messages
        : [
            'Enter valid conditions. Each group needs at least one complete condition.'
          ]
    ))
      ctx.addIssue({ code: 'custom', message })
    return z.NEVER
  }
  return result.data
})
export function visitConditions(
  condition: Condition,
  visit: (p: Predicate) => void
) {
  if ('all' in condition)
    condition.all.forEach((c) => visitConditions(c, visit))
  else if ('any' in condition)
    condition.any.forEach((c) => visitConditions(c, visit))
  else if ('not' in condition) visitConditions(condition.not, visit)
  else visit(condition)
}
