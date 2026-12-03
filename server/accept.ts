import { sql } from '../src/server/db'

// Read-only database and local HTTP acceptance: never queue or drain a run.
try {
  const response = await fetch(
    `http://127.0.0.1:${process.env.PORT || 3016}/healthz`,
    {
      signal: AbortSignal.timeout(3000)
    }
  )
  const state = await response.json()
  if (
    !response.ok ||
    !state.ok ||
    state.revision !== process.env.SOURCE_REVISION
  )
    throw new Error('revision unavailable')
  const [role] = await sql`select current_user as name,
    has_schema_privilege(current_user, 'public', 'CREATE') as can_create`
  if (role.name !== 'postroom_runtime' || role.can_create)
    throw new Error('runtime privileges invalid')
  await sql`select id from rules limit 0`
  await sql`select id from auth_user limit 0`
  await sql`select user_id from user_profile limit 0`
  await sql`select id, user_id from mail_accounts limit 0`
  await sql`select user_id, account_id from runs limit 0`
} finally {
  await sql.end({ timeout: 2 })
}
