import { z } from 'zod'
import { ruleInput } from '../src/lib/rules'
import { findUserByEmail, importRules } from '../src/server/store'
import { sql } from '../src/server/db'
try {
  const [path, email] = process.argv.slice(2)
  if (!path || path.startsWith('--') || !email || email.startsWith('--'))
    throw new Error(
      'Usage: bun server/import-rules.ts /private/rules.json owner@example.com [--apply]'
    )
  const definitions = z
    .array(ruleInput)
    .min(1)
    .max(100)
    .parse(await Bun.file(path).json())
  const user = await findUserByEmail(email)
  if (!user) throw new Error('Owner has not signed in yet')
  if (process.argv.includes('--apply'))
    console.log(
      `Imported ${await importRules(definitions, user.id)} paused rules for that user. Existing names received new revisions.`
    )
  else
    console.log(
      `Validated ${definitions.length} rules. No writes performed; pass --apply to import them paused.`
    )
} catch {
  console.error(
    'Import failed. Check the private file against the rule schema, that the owner has signed in, and stop any active worker. Values are omitted from this log.'
  )
  process.exitCode = 1
} finally {
  await sql.end()
}
