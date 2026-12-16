import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { Database } from './types.js';

// Return NUMERIC as string so money never passes through floating point (BR-019).
pg.types.setTypeParser(pg.types.builtins.NUMERIC, (v) => v);
// Return DATE as 'YYYY-MM-DD' (a calendar day has no time zone).
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);

export function createPool(connectionString: string): pg.Pool {
  return new pg.Pool({ connectionString, max: 10, options: '-c timezone=UTC' });
}

export function createDb(pool: pg.Pool): Kysely<Database> {
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}
