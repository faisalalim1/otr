import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../../common/app-error.js';
import { audit, type Actor, type Db } from '../../common/db-helpers.js';
import { DB } from '../../common/tokens.js';
import { sumMoney } from '../../domain/money.js';
import { refundForUnits } from '../../domain/refund-calc.js';
import { RECEIVABLE } from '../../domain/state-machine.js';
import { claimRefundUnits, settleReturnQty } from '../shared/ledger.js';
import { lockReturn, notify, transitionReturn } from '../shared/workflow.js';
import { RefundsService } from '../refunds/refunds.service.js';
import { ReturnsService } from '../returns/returns.service.js';

export const ReceiptBody = z.object({
  items: z
    .array(z.object({ returnItemId: z.uuid(), quantityReceived: z.number().int().min(0).max(999), note: z.string().trim().max(500).optional() }))
    .min(1),
});

export const InspectionBody = z.object({
  items: z
    .array(
      z.object({
        returnItemId: z.uuid(),
        result: z.enum(['PASS', 'FAIL']),
        conditionCode: z.enum(['NEW', 'GOOD', 'DAMAGED', 'USED', 'WRONG_ITEM', 'MISSING_PARTS']),
        notes: z.string().trim().max(500).optional(),
      }),
    )
    .min(1),
});

/** US-05: warehouse receipt and inspection. Both are idempotent per item (TC-WH-003). */
@Injectable()
export class WarehouseService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly refunds: RefundsService,
    private readonly returns: ReturnsService,
  ) {}

  async receive(returnNo: string, body: z.infer<typeof ReceiptBody>, actor: Actor) {
    await this.db.transaction().execute(async (tx) => {
      const ret = await lockReturn(tx, { returnNo });
      if (!RECEIVABLE.includes(ret.status) || (ret.status === 'APPROVED' && ret.method !== 'SELF_SHIP')) {
        throw new AppError('INVALID_STATE_TRANSITION', `A return in ${ret.status} cannot be received.`);
      }
      const items = await tx.selectFrom('return_items').selectAll().where('return_id', '=', ret.id).execute();
      const notes: string[] = [];
      for (const line of body.items) {
        const it = items.find((i) => i.id === line.returnItemId);
        if (!it) throw new AppError('VALIDATION_FAILED', 'One of the items is not part of this return.');
        const approved = it.quantity_approved ?? it.quantity_requested;
        if (line.quantityReceived > approved) {
          throw new AppError('VALIDATION_FAILED', `Received quantity (${line.quantityReceived}) is more than approved (${approved}).`, { returnItemId: it.id });
        }
        const inserted = await tx
          .insertInto('receipts')
          .values({ return_item_id: it.id, quantity_received: line.quantityReceived, note: line.note ?? null, received_by: actor.id! })
          .onConflict((oc) => oc.doNothing())
          .returning('return_item_id')
          .executeTakeFirst();
        if (!inserted) continue; // already received: a repeat scan never counts twice
        await tx.updateTable('return_items').set({ quantity_received: line.quantityReceived }).where('id', '=', it.id).execute();
        if (line.quantityReceived < approved) notes.push(`Short by ${approved - line.quantityReceived} on ${it.id.slice(0, 8)}`);
        await audit(tx, actor, 'return.item_received', { type: 'return', id: returnNo }, { after: { returnItemId: it.id, quantityReceived: line.quantityReceived, approved } });
      }
      const received = await tx.selectFrom('receipts').select('return_item_id').where('return_item_id', 'in', items.map((i) => i.id)).execute();
      if (received.length === items.length && ret.status !== 'RECEIVED') {
        // The warehouse is the source of truth: a parcel in hand closes any open pickup.
        await tx.updateTable('pickups').set({ status: 'PICKED_UP' }).where('return_id', '=', ret.id).where('status', 'in', ['REQUESTED', 'SCHEDULED']).execute();
        await transitionReturn(tx, ret, 'RECEIVED', actor, { note: notes.length ? `Received with discrepancy: ${notes.join('; ')}` : 'All items received' });
        await notify(tx, 'return_received', ret.customer_id, { returnNo }, `return_received:${returnNo}`);
      }
    });
    return this.returns.detail(returnNo, { staff: true });
  }

  async inspect(returnNo: string, body: z.infer<typeof InspectionBody>, actor: Actor) {
    await this.db.transaction().execute(async (tx) => {
      let ret = await lockReturn(tx, { returnNo });
      if (ret.status !== 'RECEIVED') throw new AppError('INVALID_STATE_TRANSITION', `Inspect after receipt (this return is ${ret.status}).`);
      const items = await tx.selectFrom('return_items').selectAll().where('return_id', '=', ret.id).execute();
      for (const line of body.items) {
        const it = items.find((i) => i.id === line.returnItemId);
        if (!it) throw new AppError('VALIDATION_FAILED', 'One of the items is not part of this return.');
        if (it.quantity_received === null) throw new AppError('INVALID_STATE_TRANSITION', 'Record the receipt for this item first.');
        const inserted = await tx
          .insertInto('inspections')
          .values({ return_item_id: it.id, result: line.result, condition_code: line.conditionCode, notes: line.notes ?? null, inspector_id: actor.id! })
          .onConflict((oc) => oc.doNothing())
          .returning('return_item_id')
          .executeTakeFirst();
        if (!inserted) continue;
        await tx.updateTable('return_items').set({ inspection_result: line.result }).where('id', '=', it.id).execute();
        await audit(tx, actor, 'return.item_inspected', { type: 'return', id: returnNo }, { after: { returnItemId: it.id, result: line.result, condition: line.conditionCode } });
      }

      const inspected = await tx.selectFrom('return_items').selectAll().where('return_id', '=', ret.id).execute();
      if (inspected.some((i) => i.inspection_result === null)) return; // more items to inspect

      // All items inspected: settle the ledger and work out the refund.
      const amounts: string[] = [];
      for (const it of inspected) {
        const reserved = it.quantity_approved ?? it.quantity_requested;
        const passed = it.inspection_result === 'PASS' ? (it.quantity_received ?? 0) : 0;
        await settleReturnQty(tx, it.order_item_id, reserved, passed);
        let amount = '0.00';
        if (passed > 0) {
          const line = await tx.selectFrom('order_items').select(['line_total', 'quantity']).where('id', '=', it.order_item_id).executeTakeFirstOrThrow();
          const before = await claimRefundUnits(tx, it.order_item_id, passed);
          amount = refundForUnits({ lineTotal: line.line_total, quantity: line.quantity, alreadyRefundedUnits: before, units: passed });
        }
        await tx.updateTable('return_items').set({ refund_amount: amount }).where('id', '=', it.id).execute();
        amounts.push(amount);
      }
      const total = sumMoney(amounts);
      const anyPass = inspected.some((i) => i.inspection_result === 'PASS' && (i.quantity_received ?? 0) > 0);
      ret = await transitionReturn(tx, ret, 'INSPECTED', actor, { note: anyPass ? `Refund due: ₹${total}` : 'No item passed inspection' });
      if (anyPass && total !== '0.00') {
        await this.refunds.createRefund(tx, { orderId: ret.order_id, customerId: ret.customer_id, sourceType: 'RETURN', returnId: ret.id, amount: total }, actor);
        await transitionReturn(tx, ret, 'REFUND_PENDING', actor, { note: `Refund of ₹${total} started` });
      } else {
        await transitionReturn(tx, ret, 'SENT_BACK', actor, { note: 'Items failed inspection and will be sent back' });
        await notify(tx, 'return_sent_back', ret.customer_id, { returnNo }, `return_sent_back:${returnNo}`);
      }
    });
    return this.returns.detail(returnNo, { staff: true });
  }
}
