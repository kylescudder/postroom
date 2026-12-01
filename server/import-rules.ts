import { z } from 'zod'
import { ruleInput } from '../src/lib/rules'
import { importRules } from '../src/server/store'
import { sql } from '../src/server/db'
try {
  const path = process.argv[2]
  if (!path || path.startsWith('--'))
    throw new Error(
      'Usage: bun server/import-rules.ts /private/rules.json [--apply]'
    )
  const definitions = z
    .array(ruleInput)
    .min(1)
    .max(100)
    .parse(await Bun.file(path).json())
  if (process.argv.includes('--apply'))
    console.log(
      `Imported ${await importRules(definitions)} paused rules. Existing names received new revisions.`
    )
  else
    console.log(
      `Validated ${definitions.length} rules. No writes performed; pass --apply to import them paused.`
    )
} catch {
  console.error(
    'Import failed. Check the private file against the rule schema and stop any active worker. Values are omitted from this log.'
  )
  process.exitCode = 1
} finally {
  await sql.end()
}
