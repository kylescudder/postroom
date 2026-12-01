import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from './schema'
export const sql = postgres(
  process.env.DATABASE_URL || 'postgres://localhost/postroom',
  { max: 5, idle_timeout: 20, connect_timeout: 10, onnotice: () => {} }
)
export const db = drizzle(sql, { schema })
