import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { AppError } from './app-error.js';
import type { Db } from './db-helpers.js';
import { DB } from './tokens.js';

/**
 * Fixed-window counters stored in Postgres, so a limit survives a restart and is shared by
 * every API instance. Callers decide what counts: sign-in and tracking only count failures,
 * so a legitimate user is never locked out by their own successful requests.
 */
@Injectable()
export class RateLimiter {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Throws 429 when `key` has already reached `limit` in its current window. */
  async assertAllowed(key: string, limit: number, message: string) {
    const r = await sql<{ count: number }>`select count from rate_limits where key = ${safeKey(key)} and expires_at > now()`.execute(this.db);
    if ((r.rows[0]?.count ?? 0) >= limit) throw new AppError('RATE_LIMITED', message);
  }

  /** Counts one event. A new window starts when the previous one has expired. */
  async hit(key: string, windowSeconds: number) {
    await sql`
      insert into rate_limits (key, count, expires_at)
      values (${safeKey(key)}, 1, now() + ${windowSeconds}::int * interval '1 second')
      on conflict (key) do update set
        count = case when rate_limits.expires_at <= now() then 1 else rate_limits.count + 1 end,
        expires_at = case when rate_limits.expires_at <= now() then excluded.expires_at else rate_limits.expires_at end
    `.execute(this.db);
  }

  /** Housekeeping: drop windows that have ended. */
  async purgeExpired() {
    await sql`delete from rate_limits where expires_at <= now()`.execute(this.db);
  }
}

/** Keys include caller-supplied values (an IP address), so cap the length the table allows. */
function safeKey(key: string) {
  return key.slice(0, 200);
}
