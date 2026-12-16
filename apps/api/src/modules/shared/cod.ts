import type { Tx } from '../../common/db-helpers.js';
import { fromPaise, toPaise } from '../../domain/money.js';

/**
 * Cash on delivery: the money is collected when a package is handed over, so that is when
 * the payment becomes "captured" (and refundable if the item later comes back).
 *
 * Each delivered package adds the value of its items. When the whole order has been
 * delivered the amount is trued up to the order total minus anything cancelled, which
 * also brings in shipping and any rounding.
 */
export async function collectCashOnDelivery(tx: Tx, orderId: string, shipmentId: string, orderStatus: string, at: Date) {
  const pay = await tx
    .selectFrom('order_payments')
    .select(['id', 'captured_amount'])
    .where('order_id', '=', orderId)
    .where('method', '=', 'COD')
    .forUpdate()
    .executeTakeFirst();
  if (!pay) return;

  const order = await tx.selectFrom('orders').select('grand_total').where('id', '=', orderId).executeTakeFirstOrThrow();
  const cancelled = await tx.selectFrom('cancellations').select('refund_amount').where('order_id', '=', orderId).execute();
  const target = toPaise(order.grand_total) - cancelled.reduce((a, c) => a + toPaise(c.refund_amount), 0n);

  const lines = await tx
    .selectFrom('shipment_items as s')
    .innerJoin('order_items as i', 'i.id', 's.order_item_id')
    .select(['s.quantity', 'i.line_total', 'i.quantity as ordered'])
    .where('s.shipment_id', '=', shipmentId)
    .execute();
  const delivered = lines.reduce((a, l) => a + (toPaise(l.line_total) * BigInt(l.quantity)) / BigInt(l.ordered), 0n);

  const current = toPaise(pay.captured_amount);
  let next = orderStatus === 'DELIVERED' ? target : current + delivered;
  if (next > target) next = target;
  if (next <= current) return; // already collected (fixtures, or a repeated event)
  await tx.updateTable('order_payments').set({ status: 'CAPTURED', captured_amount: fromPaise(next), captured_at: at }).where('id', '=', pay.id).execute();
}
