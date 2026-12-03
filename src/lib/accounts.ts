import { z } from 'zod'

const hostname =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/
const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((v) => !/[\r\n\0]/.test(v), 'Use a single line of text')

export const accountInput = z.object({
  name: line(60),
  host: z
    .string()
    .trim()
    .toLowerCase()
    .regex(hostname, 'Enter the IMAP server name, e.g. imap.example.com')
    .refine(
      (v) => !/^[\d.]+$/.test(v),
      'Enter the server name rather than an IP address'
    ),
  port: z.coerce
    .number()
    .int()
    .min(1, 'Enter a valid port')
    .max(65535, 'Enter a valid port')
    .default(993),
  username: line(320),
  // Blank on edit keeps the stored password. It is never returned to the browser.
  password: z
    .string()
    .max(1000)
    .refine((v) => !/[\r\n\0]/.test(v), 'Use a valid password')
    .optional()
    .transform((v) => (v ? v : undefined))
})
export type AccountInput = z.input<typeof accountInput>

export type AccountCheck = 'unchecked' | 'ok' | 'failed'
export type MailAccount = {
  id: string
  name: string
  host: string
  port: number
  username: string
  revision: number
  checkStatus: AccountCheck
  checkMessage: string | null
  checkedAt: string | null
  listenerStatus: 'listening' | 'retrying' | null
  listenerAt: string | null
  createdAt: string
  updatedAt: string
}
