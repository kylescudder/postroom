import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { db, sql } from '../src/server/db'
try {
  await migrate(db, { migrationsFolder: 'drizzle' })
  console.log('Migrations applied')
} finally {
  await sql.end()
}
