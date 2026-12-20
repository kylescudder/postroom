import { z } from 'zod'

export const runStatuses = [
  'queued',
  'running',
  'succeeded',
  'partial',
  'failed',
  'interrupted'
] as const
const day = z.iso.date().refine((value) => value >= '0001-01-01')
export const runFilters = z
  .object({
    q: z.string().trim().max(200).optional(),
    status: z.enum(runStatuses).optional(),
    mode: z.enum(['dry_run', 'live']).optional(),
    trigger: z.enum(['manual', 'schedule', 'imap']).optional(),
    before: z.uuid().optional(),
    from: day.optional(),
    to: day.optional()
  })
  .refine(
    ({ from, to }) => !from || !to || from <= to,
    'Choose an end date on or after the start date.'
  )
