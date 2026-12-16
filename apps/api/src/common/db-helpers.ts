import { createHash } from 'node:crypto';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Database } from '../db/types.js';
import { AppError } from './app-error.js';

export type Db = Kysely<Database>;
export type Tx = Transaction<Database>;
export type Executor = Db | Tx;

export type ActorType = 'CUSTOMER' | 'STAFF' | 'SYSTEM' | 'COURIER' | 'PROVIDER';
export interface Actor {
  id: string | null;
  role: string; // user role, or SYSTEM / COURIER / PROVIDER
  type: ActorType;
  correlationId?: string;
}
export const SYSTEM_ACTOR: Actor = { id: null, role: 'SYSTEM', type: 'SYSTEM' };

/** Business numbers like RMA-100001, REF-500001, CAN-700001. */
export async function nextNumber(tx: Executor, seq: 'return_no_seq' | 'refund_no_seq' | 'cancellation_no_seq' | 'order_no_seq', prefix: string) {
  const r = await sql<{ n: string }>`select nextval(${seq}::regclass)::text as n`.execute(tx);
  return `${prefix}-${r.rows[0]!.n}`;
}

/** Transactional outbox: the event commits (or not) together with the state change. */
export async function emit(
  tx: Executor,
  eventType: string,
  aggregate: { type: string; id: string },
  payload: Record<string, unknown>,
) {
  await tx
    .insertInto('outbox_events')
    .values({ event_type: eventType, aggregate_type: aggregate.type, aggregate_id: aggregate.id, payload: JSON.stringify(payload) })
    .execute();
}

/**
 * Append-only audit log with a hash chain (FR-AU-031). An advisory lock keeps the chain
 * linear; any edited row breaks the chain from that point (see verifyAuditChain).
 */
export async function audit(
  tx: Tx,
  actor: Actor,
  action: string,
  entity: { type: string; id: string },
  change: { before?: unknown; after?: unknown; reason?: string } = {},
) {
  await sql`select pg_advisory_xact_lock(hashtext('audit_chain'))`.execute(tx);
  const prev = await tx.selectFrom('audit_logs').select('hash').orderBy('id', 'desc').limit(1).executeTakeFirst();
  const occurredAt = new Date();
  const row = {
    actor_id: actor.id,
    actor_role: actor.role,
    action,
    entity_type: entity.type,
    entity_id: entity.id,
    before: change.before === undefined ? null : stableStringify(change.before),
    after: change.after === undefined ? null : stableStringify(change.after),
    reason: change.reason ?? null,
    correlation_id: actor.correlationId ?? null,
    occurred_at: occurredAt,
    prev_hash: prev?.hash ?? null,
  };
  const hash = auditHash(row);
  await tx.insertInto('audit_logs').values({ ...row, hash }).execute();
}

export function auditHash(row: {
  actor_id: string | null;
  actor_role: string;
  action: string;
  entity_type: string;
  entity_id: string;
  before: string | null;
  after: string | null;
  reason: string | null;
  occurred_at: Date;
  prev_hash: string | null;
}): string {
  return createHash('sha256')
    .update(
      [
        row.prev_hash ?? '',
        row.actor_id ?? '',
        row.actor_role,
        row.action,
        row.entity_type,
        row.entity_id,
        row.before ?? '',
        row.after ?? '',
        row.reason ?? '',
        row.occurred_at.toISOString(),
      ].join('|'),
    )
    .digest('hex');
}

/** Walks the audit chain; returns the first broken row id, or null when intact. */
export async function verifyAuditChain(db: Executor): Promise<string | null> {
  const rows = await db.selectFrom('audit_logs').selectAll().orderBy('id').execute();
  let prev: string | null = null;
  for (const r of rows) {
    const recomputed = auditHash({
      ...r,
      before: r.before === null ? null : stableStringify(r.before),
      after: r.after === null ? null : stableStringify(r.after),
    });
    if (r.prev_hash !== prev || r.hash !== recomputed) return r.id;
    prev = r.hash;
  }
  return null;
}

/** Parses an If-Match header ("3" or W/"3") into a version number. */
export function parseIfMatch(header: string | undefined, required: boolean): number | null {
  if (!header) {
    if (required) throw new AppError('VALIDATION_FAILED', 'If-Match header with the record version is required.');
    return null;
  }
  const m = /^(?:W\/)?"?(\d+)"?$/.exec(header.trim());
  if (!m) throw new AppError('VALIDATION_FAILED', 'If-Match must be the record version, e.g. "3".');
  return Number(m[1]);
}

export function etag(version: number) {
  return `"${version}"`;
}

/** JSON with sorted keys, so the same value always serialises the same way (jsonb reorders keys). */
export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (v instanceof Date) return JSON.stringify(v.toISOString());
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  const obj = v as Record<string, unknown>;
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(',')}}`;
}
