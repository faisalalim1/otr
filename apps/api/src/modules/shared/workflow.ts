import { AppError } from '../../common/app-error.js';
import { audit, emit, type Actor, type Tx } from '../../common/db-helpers.js';
import { assertTransition } from '../../domain/state-machine.js';
import { deriveOrderStatus } from '../../domain/order-status.js';
import type { ReturnRow } from '../../db/types.js';

const TERMINAL = new Set(['REJECTED', 'CANCELLED', 'COMPLETED', 'SENT_BACK']);

/** Locks a return row for the rest of the transaction. */
export async function lockReturn(tx: Tx, where: { returnNo?: string; id?: string; customerId?: string }) {
  let q = tx.selectFrom('returns').selectAll().forUpdate();
  if (where.returnNo) q = q.where('return_no', '=', where.returnNo);
  if (where.id) q = q.where('id', '=', where.id);
  if (where.customerId) q = q.where('customer_id', '=', where.customerId);
  const row = await q.executeTakeFirst();
  if (!row) throw new AppError('NOT_FOUND', 'Return not found.');
  return row;
}

export function checkVersion(row: { version: number }, expected: number | null) {
  if (expected !== null && row.version !== expected) {
    throw new AppError('VERSION_CONFLICT', 'This return was changed by someone else. Refresh and try again.', {
      currentVersion: row.version,
    });
  }
}

/**
 * The only way a return changes status: checks the transition table, bumps the version,
 * writes history and an audit entry — all in the caller's transaction.
 */
export async function transitionReturn(
  tx: Tx,
  ret: ReturnRow,
  to: string,
  actor: Actor,
  opts: { note?: string; patch?: Partial<Record<'decision_note' | 'rejection_reason' | 'cancel_reason' | 'decided_by', string | null>> & { decided_at?: Date } } = {},
): Promise<ReturnRow> {
  assertTransition(ret.status, to);
  const updated = await tx
    .updateTable('returns')
    .set({
      ...opts.patch,
      status: to,
      version: ret.version + 1,
      closed_at: TERMINAL.has(to) ? new Date() : null,
    })
    .where('id', '=', ret.id)
    .where('version', '=', ret.version)
    .returningAll()
    .executeTakeFirst();
  if (!updated) throw new AppError('VERSION_CONFLICT', 'This return was changed by someone else. Refresh and try again.');
  await tx
    .insertInto('return_status_history')
    .values({ return_id: ret.id, from_status: ret.status, to_status: to, actor_id: actor.id, actor_type: actor.type, note: opts.note ?? null })
    .execute();
  await audit(tx, actor, `return.${to.toLowerCase()}`, { type: 'return', id: ret.return_no }, {
    before: { status: ret.status, version: ret.version },
    after: { status: to, version: updated.version },
    reason: opts.note,
  });
  return updated;
}

/** Recomputes the order's derived status from its ledgers and records any change. */
export async function recomputeOrderStatus(tx: Tx, orderId: string, actor: Actor, note?: string) {
  const order = await tx.selectFrom('orders').select(['id', 'status', 'version']).where('id', '=', orderId).forUpdate().executeTakeFirstOrThrow();
  const lines = await tx
    .selectFrom('order_item_ledger as l')
    .innerJoin('order_items as i', 'i.id', 'l.order_item_id')
    .select(['l.ordered_qty', 'l.shipped_qty', 'l.delivered_qty', 'l.cancelled_qty'])
    .where('i.order_id', '=', orderId)
    .execute();
  const paid = await tx
    .selectFrom('order_payments')
    .select('id')
    .where('order_id', '=', orderId)
    .where((eb) => eb.or([eb('status', '=', 'CAPTURED'), eb('method', '=', 'COD')]))
    .executeTakeFirst();
  const next = deriveOrderStatus(
    lines.map((l) => ({ ordered: l.ordered_qty, shipped: l.shipped_qty, delivered: l.delivered_qty, cancelled: l.cancelled_qty })),
    !!paid,
  );
  if (next === order.status) return next;
  await tx.updateTable('orders').set({ status: next, version: order.version + 1 }).where('id', '=', orderId).execute();
  await tx
    .insertInto('order_status_history')
    .values({ order_id: orderId, from_status: order.status, to_status: next, actor_id: actor.id, note: note ?? null })
    .execute();
  return next;
}

export type Template =
  | 'order_placed'
  | 'order_shipped'
  | 'order_cancelled'
  | 'return_requested'
  | 'return_approved'
  | 'return_rejected'
  | 'return_cancelled'
  | 'pickup_scheduled'
  | 'pickup_failed'
  | 'return_received'
  | 'return_sent_back'
  | 'refund_initiated'
  | 'refund_successful'
  | 'shipment_out_for_delivery'
  | 'shipment_delivered'
  | 'shipment_delayed';

/** Queues an email through the outbox; the worker renders and sends it once (dedupeKey). */
export async function notify(tx: Tx, template: Template, userId: string, data: Record<string, unknown>, dedupeKey: string) {
  await emit(tx, 'Notify', { type: 'user', id: userId }, { template, userId, data, dedupeKey });
}
