import { z } from 'zod'
import { conditionInput } from './conditions'

const mailbox = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((v) => !/[\r\n\0]/.test(v), 'Use a valid folder name')
export const ruleInput = z
  .object({
    name: z.string().trim().min(1).max(100),
    schemaVersion: z.literal(2).default(2),
    kind: z.enum(['sender', 'domain', 'subject', 'conditions']),
    match: conditionInput.optional(),
    keepWhen: conditionInput.optional(),
    value: z.string().max(200).default(''),
    destination: mailbox,
    subjectContains: z.string().max(200).default(''),
    keepSubjects: z
      .array(z.string().trim().min(1).max(100))
      .max(30)
      .default([]),
    replyDomain: z.string().trim().max(200).default(''),
    // Rules never apply to a mail account implicitly: choose all or specific accounts.
    accountScope: z.enum(['all', 'selected']).default('selected'),
    accountIds: z.array(z.uuid()).max(50).default([]),
    enabled: z.boolean().default(false)
  })
  .superRefine((v, ctx) => {
    if (new Set(v.accountIds).size !== v.accountIds.length)
      ctx.addIssue({
        code: 'custom',
        path: ['accountIds'],
        message: 'Choose each mail account once'
      })

    if (v.kind === 'conditions' && !v.match)
      ctx.addIssue({
        code: 'custom',
        path: ['match'],
        message: 'Add at least one matching condition'
      })
    if (v.kind !== 'conditions' && !v.value.trim())
      ctx.addIssue({
        code: 'custom',
        path: ['value'],
        message: 'Enter a match value'
      })
    if (/[\r\n\0]/.test(v.value))
      ctx.addIssue({
        code: 'custom',
        path: ['value'],
        message: 'Use a valid match value'
      })
    if (v.kind === 'sender' && !z.email().safeParse(v.value).success)
      ctx.addIssue({
        code: 'custom',
        path: ['value'],
        message: 'Enter a complete sender email address'
      })
    if (
      v.kind === 'domain' &&
      !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(v.value)
    )
      ctx.addIssue({
        code: 'custom',
        path: ['value'],
        message: 'Enter an exact domain, without @ or wildcards'
      })
  })
export type RuleDefinition = z.infer<typeof ruleInput>
// Saving an enabled rule requires an explicit account choice. Kept out of
// ruleInput so stored definitions and run snapshots still evaluate unchanged.
export const accountChoiceMissing = (
  rule: Pick<RuleDefinition, 'enabled' | 'accountScope' | 'accountIds'>
) => rule.enabled && rule.accountScope === 'selected' && !rule.accountIds.length
export const accountChoiceMessage =
  'Choose which mail accounts this rule applies to'
export const appliesTo = (
  rule: Pick<RuleDefinition, 'accountScope' | 'accountIds'>,
  accountId: string
) =>
  (rule.accountScope ?? 'selected') === 'all' ||
  (rule.accountIds ?? []).includes(accountId)
export type Rule = RuleDefinition & {
  id: string
  revision: number
  updatedAt: string
  migrationRequired?: boolean
}
export type Mail = {
  uid: string
  uidValidity: string
  from: string
  subject: string
  date: string
  replyTo?: string
  headers?: Partial<Record<string, string[]>>
  snippet?: string
  malformed?: boolean
}
export type Decision = {
  action: 'move' | 'keep'
  reason: string
  rules: string[]
  destination?: string
}
