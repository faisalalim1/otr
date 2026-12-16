import { sql } from 'kysely';
import { AppError } from '../../common/app-error.js';
import type { Tx } from '../../common/db-helpers.js';

/**
 * Quantity ledger writes. Each is a single conditional UPDATE: if the guard fails,
 * zero rows change and we refuse. Concurrent requests serialise on the row lock,
 * and the table's CHECK constraints are the last line of defence (review doc §4).
 */
export async function reserveReturnQty(tx: Tx, orderItemId: string, qty: number) {
  const r = await tx
    .updateTable('order_item_ledger')
    .set({ active_return_qty: sql`active_return_qty + ${qty}` })
    .where('order_item_id', '=', orderItemId)
    .where(sql<boolean>`delivered_qty - returned_qty - active_return_qty >= ${qty}`)
    .executeTakeFirst();
  if (Number(r.numUpdatedRows) !== 1) {
    throw new AppError('RETURN_QUANTITY_EXCEEDED', 'You are trying to return more units than are available.', { orderItemId });
  }
}

export async function releaseReturnQty(tx: Tx, orderItemId: string, qty: number) {
  if (qty <= 0) return;
  await tx
    .updateTable('order_item_ledger')
    .set({ active_return_qty: sql`active_return_qty - ${qty}` })
    .where('order_item_id', '=', orderItemId)
    .execute();
}

/** After inspection: the reserved units leave "active"; units that passed become "returned". */
export async function settleReturnQty(tx: Tx, orderItemId: string, reservedQty: number, passedQty: number) {
  await tx
    .updateTable('order_item_ledger')
    .set({
      active_return_qty: sql`active_return_qty - ${reservedQty}`,
      returned_qty: sql`returned_qty + ${passedQty}`,
    })
    .where('order_item_id', '=', orderItemId)
    .execute();
}

export async function cancelQty(tx: Tx, orderItemId: string, qty: number) {
  const r = await tx
    .updateTable('order_item_ledger')
    .set({ cancelled_qty: sql`cancelled_qty + ${qty}` })
    .where('order_item_id', '=', orderItemId)
    .where(sql<boolean>`ordered_qty - shipped_qty - cancelled_qty >= ${qty}`)
    .executeTakeFirst();
  if (Number(r.numUpdatedRows) !== 1) {
    throw new AppError('ORDER_NOT_CANCELLABLE', 'This item has already shipped or was cancelled.', { orderItemId });
  }
}

/** Claims units for a refund so the rounding remainder lands on the last unit exactly once. */
export async function claimRefundUnits(tx: Tx, orderItemId: string, units: number): Promise<number> {
  const row = await tx
    .updateTable('order_item_ledger')
    .set({ refunded_units: sql`refunded_units + ${units}` })
    .where('order_item_id', '=', orderItemId)
    .where(sql<boolean>`ordered_qty - refunded_units >= ${units}`)
    .returning(sql<number>`refunded_units - ${units}`.as('before'))
    .executeTakeFirst();
  if (!row) throw new AppError('REFUND_EXCEEDS_BALANCE', 'These units have already been refunded.', { orderItemId });
  return Number(row.before);
}
