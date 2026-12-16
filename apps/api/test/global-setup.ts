import pg from 'pg';
import { migrate } from '../src/db/migrate.js';

/** Creates the test database if needed and applies all migrations once per run. */
export default async function setup() {
  const base = process.env.DATABASE_URL ?? 'postgres://otr:otr@localhost:5432/otr';
  const testUrl = process.env.TEST_DATABASE_URL ?? base.replace(/\/[^/]+$/, '/otr_test');
  const admin = new pg.Client({ connectionString: testUrl.replace(/\/[^/]+$/, '/postgres') });
  await admin.connect();
  const exists = await admin.query('select 1 from pg_database where datname = $1', ['otr_test']);
  if (!exists.rowCount) await admin.query('create database otr_test');
  await admin.end();
  await migrate(testUrl, () => {});
}
