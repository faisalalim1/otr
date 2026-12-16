/**
 * Loads demo data. Safe by default: does nothing if users already exist.
 *   pnpm db:seed           seed an empty database
 *   pnpm db:seed --reset   wipe all business data, then seed (dev/test only)
 */
import { createDb, createPool } from './db.js';
import { resetDatabase, seed, SEED_PASSWORD, USERS } from './seed-data.js';

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const reset = process.argv.includes('--reset');
  if (reset && process.env.NODE_ENV === 'production') throw new Error('Refusing to reset a production database.');
  const pool = createPool(url);
  const db = createDb(pool);
  try {
    if (reset) {
      await resetDatabase(db);
      console.log('Database reset.');
    } else {
      const existing = await db.selectFrom('users').select('id').limit(1).executeTakeFirst();
      if (existing) {
        console.log('Data already present; nothing to seed. Use --reset to start over.');
        return;
      }
    }
    await seed(db);
    console.log(`Seeded demo data. Sign in with any of these (password ${SEED_PASSWORD}):`);
    for (const u of Object.values(USERS)) console.log(`  ${u.role.padEnd(9)} ${u.email}`);
  } finally {
    await db.destroy();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
