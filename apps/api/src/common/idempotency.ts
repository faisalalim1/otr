import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { AppError } from './app-error.js';
import { DB } from './tokens.js';
import { stableStringify, type Db } from './db-helpers.js';

/**
 * API idempotency (review doc §6). One row per (user, route, key):
 *  - same key + same body → the stored response is replayed, nothing runs twice
 *  - same key + different body → 422 IDEMPOTENCY_KEY_REUSED
 *  - same key while the first call is still running → 409 IDEMPOTENCY_IN_PROGRESS
 * Business errors (4xx) release the key so the client can fix the input and retry.
 */
@Injectable()
export class IdempotencyService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async run<T>(
    params: { userId: string; route: string; key: string | undefined; body: unknown },
    fn: () => Promise<T>,
  ): Promise<T> {
    const key = params.key?.trim();
    if (!key) throw new AppError('VALIDATION_FAILED', 'Idempotency-Key header is required for this request.');
    if (!/^[\w-]{8,100}$/.test(key)) {
      throw new AppError('VALIDATION_FAILED', 'Idempotency-Key must be 8–100 letters, digits, - or _.');
    }
    const requestHash = createHash('sha256').update(stableStringify(params.body ?? null)).digest('hex');

    const inserted = await this.db
      .insertInto('idempotency_keys')
      .values({ user_id: params.userId, route: params.route, key, request_hash: requestHash, status: 'IN_PROGRESS' })
      .onConflict((oc) => oc.doNothing())
      .returning('key')
      .executeTakeFirst();

    if (!inserted) {
      const existing = await this.db
        .selectFrom('idempotency_keys')
        .selectAll()
        .where('user_id', '=', params.userId)
        .where('route', '=', params.route)
        .where('key', '=', key)
        .executeTakeFirstOrThrow();
      if (existing.request_hash !== requestHash) {
        throw new AppError('IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different request.');
      }
      if (existing.status === 'IN_PROGRESS') {
        throw new AppError('IDEMPOTENCY_IN_PROGRESS', 'The same request is still being processed.');
      }
      return existing.response_body as T;
    }

    try {
      const result = await fn();
      await this.db
        .updateTable('idempotency_keys')
        .set({ status: 'COMPLETED', response_status: 200, response_body: JSON.stringify(result ?? null) })
        .where('user_id', '=', params.userId)
        .where('route', '=', params.route)
        .where('key', '=', key)
        .execute();
      return result;
    } catch (err) {
      await this.db
        .deleteFrom('idempotency_keys')
        .where('user_id', '=', params.userId)
        .where('route', '=', params.route)
        .where('key', '=', key)
        .execute();
      throw err;
    }
  }

  /** Housekeeping: keys older than 24 h are removed. */
  async purgeExpired() {
    await sql`delete from idempotency_keys where created_at < now() - interval '24 hours'`.execute(this.db);
  }
}
