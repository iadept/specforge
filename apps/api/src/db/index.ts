import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { findUp } from '../paths.js';
import * as schema from './schema.js';

export function createDb(url: string) {
  const client = postgres(url, { onnotice: () => {} });
  const db = drizzle(client, { schema });
  return { db, close: () => client.end() };
}

export type Db = ReturnType<typeof createDb>['db'];

export async function runMigrations(db: Db) {
  const migrationsFolder = findUp('drizzle');
  if (!migrationsFolder) throw new Error('Migrations folder "drizzle" not found');
  await migrate(db, { migrationsFolder });
}

// Drops all tables, data and the migration journal, then reapplies migrations: an empty DB as after install.
export async function resetDatabase(url: string) {
  const sql = postgres(url, { onnotice: () => {} });
  try {
    await sql`DROP SCHEMA IF EXISTS public CASCADE`;
    await sql`DROP SCHEMA IF EXISTS drizzle CASCADE`;
    await sql`CREATE SCHEMA public`;
  } finally {
    await sql.end();
  }
  const { db, close } = createDb(url);
  try {
    await runMigrations(db);
  } finally {
    await close();
  }
}

// PostgreSQL unique violation error code.
export function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === '23505' || e?.cause?.code === '23505';
}
