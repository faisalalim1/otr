import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { RETURN_CUSTOMER_LABEL, type ReturnStatus } from '@otr/contracts';
import { AppError } from '../../common/app-error.js';
import { audit, emit, nextNumber, SYSTEM_ACTOR, type Actor, type Db, type Executor, type Tx } from '../../common/db-helpers.js';
import { DB } from '../../common/tokens.js';
import { decideAutoApproval } from '../../domain/auto-approval.js';
import { INELIGIBLE_MESSAGE, itemEligibility, type IneligibleReason } from '../../domain/eligibility.js';
import { fromPaise, sumMoney, toPaise } from '../../domain/money.js';
import { refundForUnits } from '../../domain/refund-calc.js';
import { CUSTOMER_CANCELLABLE } from '../../domain/state-machine.js';
import { COURIER, type CourierGateway } from '../../integrations/courier/courier-gateway.js';
import { releaseReturnQty, reserveReturnQty } from '../shared/ledger.js';
import { checkVersion, lockReturn, notify, transitionReturn } from '../shared/workflow.js';
import { decodeCursor, encodeCursor } from '../refunds/refunds.service.js';

export const CreateReturnBody = z.object({
  orderNo: z.string().trim().min(1),
  method: z.enum(['PICKUP', 'SELF_SHIP']),
  pickupAddressId: z.uuid().optional(),
  items: z
    .array(
      z.object({
        orderItemId: z.uuid(),
        quantity: z.number().int().min(1).max(99),
        reasonCode: z.string().trim().min(1),
        comment: z.string().trim().max(500).optional(),
        evidenceFileIds: z.array(z.uuid()).max(3, 'Up to 3 photos per item.').default([]),
      }),
    )
    .min(1, 'Choose at least one item.')
    .max(50)
    .refine((xs) => new Set(xs.map((x) => x.orderItemId)).size === xs.length, 'Each item may appear only once.'),
});

export const DecisionBody = z.object({
  note: z.string().trim().max(500).optional(),
  /** Partial approval: approve fewer units than requested for some items (FR-RT-044). */
  items: z.array(z.object({ returnItemId: z.uuid(), quantityApproved: z.number().int().min(0) })).optional(),
});

export const RejectBody = z.object({
  reasonCode: z.enum(['OUTSIDE_POLICY', 'EVIDENCE_INSUFFICIENT', 'ITEM_USED', 'SUSPECTED_ABUSE', 'OTHER']),
  comment: z.string().trim().min(3, 'Explain the rejection to the customer (at least 3 characters).').max(500),
});

export const CancelReturnBody = z.object({ reason: z.string().trim().max(300).optional() });

const ELIGIBILITY_ERROR: Record<IneligibleReason, 'RETURN_WINDOW_EXPIRED' | 'ITEM_NOT_RETURNABLE' | 'RETURN_QUANTITY_EXCEEDED'> = {
  WINDOW_EXPIRED: 'RETURN_WINDOW_EXPIRED',
  NOT_RETURNABLE: 'ITEM_NOT_RETURNABLE',
  CATEGORY_EXCLUDED: 'ITEM_NOT_RETURNABLE',
  NOT_DELIVERED: 'ITEM_NOT_RETURNABLE',
  NOTHING_LEFT_TO_RETURN: 'RETURN_QUANTITY_EXCEEDED',
};

@Injectable()
export class ReturnsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(COURIER) private readonly courier: CourierGateway,
  ) {}

  async activePolicy(ex: Executor = this.db) {
    const p = await ex.selectFrom('return_policies').selectAll().where('is_active', '=', true).executeTakeFirst();
    if (!p) throw new AppError('INTERNAL_ERROR', 'No active return policy is configured.');
    return p;
  }

  reasons() {
    return this.db
      .selectFrom('return_reasons')
      .select(['code', 'label', 'evidence_required as evidenceRequired'])
      .where('is_active', '=', true)
      .orderBy('sort_order')
      .execute();
  }

  /** Per-item eligibility for one of the customer's orders (US-02 AC1/AC2). */
  async eligibility(customerId: string, orderNo: string, now = new Date()) {
    const order = await this.db.selectFrom('orders').select(['id', 'order_no', 'shipping_address_id']).where('order_no', '=', orderNo).where('customer_id', '=', customerId).executeTakeFirst();
    if (!order) throw new AppError('NOT_FOUND', 'Order not found.');
    const policy = await this.activePolicy();
    const rows = await this.itemRows(this.db, order.id);
    const addresses = await this.db.selectFrom('addresses').selectAll().where('user_id', '=', customerId).orderBy('is_default', 'desc').execute();
    const serviceable = await Promise.all(addresses.map((a) => this.courier.isPickupServiceable(a.pincode).catch(() => false)));
    return {
      orderNo,
      policy: {
        windowDays: policy.window_days,
        timezone: policy.timezone,
        autoApproveMaxAmount: policy.auto_approve_max_amount,
      },
      addresses: addresses.map((a, i) => ({
        id: a.id,
        label: `${a.name}, ${a.line1}, ${a.city} ${a.pincode}`,
        pincode: a.pincode,
        isDefault: a.is_default,
        pickupAvailable: serviceable[i],
      })),
      items: rows.map((r) => {
        const e = itemEligibility({
          now,
          isReturnable: r.is_returnable,
          categoryCode: r.category_code,
          deliveredQty: r.delivered_qty,
          activeReturnQty: r.active_return_qty,
          returnedQty: r.returned_qty,
          deliveredAt: r.delivered_at,
          policy,
        });
        return {
          orderItemId: r.id,
          name: r.product_name,
          sku: r.sku,
          unitPrice: r.unit_price,
          quantity: r.quantity,
          eligible: e.eligible,
          returnableQty: e.returnableQty,
          deadline: e.deadline,
          reason: e.reason ?? null,
          message: e.reason ? INELIGIBLE_MESSAGE[e.reason] : null,
          estimatedRefundPerUnit: refundForUnits({ lineTotal: r.line_total, quantity: r.quantity, alreadyRefundedUnits: 0, units: 1 }),
        };
      }),
    };
  }

  /** US-02: create a return. Eligibility, evidence, serviceability and the ledger are all checked here. */
  async create(user: { id: string; email: string }, body: z.infer<typeof CreateReturnBody>, actor: Actor, now = new Date()) {
    const order = await this.db.selectFrom('orders').selectAll().where('order_no', '=', body.orderNo).where('customer_id', '=', user.id).executeTakeFirst();
    if (!order) throw new AppError('NOT_FOUND', 'Order not found.');

    // Pickup address and serviceability are checked before the transaction (may call the courier).
    let pickupAddressId: string | null = null;
    if (body.method === 'PICKUP') {
      pickupAddressId = body.pickupAddressId ?? order.shipping_address_id;
      const address = await this.db.selectFrom('addresses').selectAll().where('id', '=', pickupAddressId).where('user_id', '=', user.id).executeTakeFirst();
      if (!address) throw new AppError('VALIDATION_FAILED', 'Choose one of your saved addresses for pickup.', { fields: { pickupAddressId: 'Unknown address' } });
      if (!(await this.courier.isPickupServiceable(address.pincode))) {
        throw new AppError('PICKUP_NOT_SERVICEABLE', `Courier pickup isn't available at PIN ${address.pincode}. Choose self-ship instead.`);
      }
    }

    const returnNo = await this.db.transaction().execute(async (tx) => {
      const policy = await this.activePolicy(tx);
      const paid = await tx
        .selectFrom('order_payments')
        .select('id')
        .where('order_id', '=', order.id)
        .where('status', '=', 'CAPTURED')
        .executeTakeFirst();
      if (!paid) throw new AppError('PAYMENT_NOT_CAPTURED', 'This order has no completed payment to refund.');

      const rows = await this.itemRows(tx, order.id);
      const reasons = await tx.selectFrom('return_reasons').selectAll().where('is_active', '=', true).execute();
      const lines: Array<{ item: (typeof body.items)[number]; row: (typeof rows)[number]; estimate: string }> = [];

      for (const item of body.items) {
        const row = rows.find((r) => r.id === item.orderItemId);
        if (!row) throw new AppError('NOT_FOUND', 'Item not found on this order.', { orderItemId: item.orderItemId });
        const e = itemEligibility({
          now,
          isReturnable: row.is_returnable,
          categoryCode: row.category_code,
          deliveredQty: row.delivered_qty,
          activeReturnQty: row.active_return_qty,
          returnedQty: row.returned_qty,
          deliveredAt: row.delivered_at,
          policy,
        });
        if (!e.eligible) throw new AppError(ELIGIBILITY_ERROR[e.reason!], `${row.product_name}: ${INELIGIBLE_MESSAGE[e.reason!]}`, { orderItemId: row.id, reason: e.reason });
        if (item.quantity > e.returnableQty) {
          throw new AppError('RETURN_QUANTITY_EXCEEDED', `${row.product_name}: you can return at most ${e.returnableQty}.`, { orderItemId: row.id, returnableQty: e.returnableQty });
        }
        const reason = reasons.find((r) => r.code === item.reasonCode);
        if (!reason) throw new AppError('VALIDATION_FAILED', 'Choose a valid return reason.', { fields: { reasonCode: 'Unknown reason' } });
        if (reason.evidence_required && item.evidenceFileIds.length === 0) {
          throw new AppError('EVIDENCE_REQUIRED', `${row.product_name}: add a photo for "${reason.label}".`, { orderItemId: row.id });
        }
        // Units already in returns or refunded don't change the per-unit estimate's rounding much; the
        // exact amount is computed at inspection.
        const estimate = refundForUnits({ lineTotal: row.line_total, quantity: row.quantity, alreadyRefundedUnits: Math.min(row.refunded_units, row.quantity - item.quantity), units: item.quantity });
        lines.push({ item, row, estimate });
      }

      // Concurrency guard: conditional reservation (TC-RT-005 / two requests for the last unit).
      for (const l of lines) await reserveReturnQty(tx, l.row.id, l.item.quantity);

      const estimated = sumMoney(lines.map((l) => l.estimate));
      const returnNo = await nextNumber(tx, 'return_no_seq', 'RMA');
      const ret = await tx
        .insertInto('returns')
        .values({
          return_no: returnNo,
          order_id: order.id,
          customer_id: user.id,
          policy_id: policy.id,
          status: 'REQUESTED',
          method: body.method,
          pickup_address_id: pickupAddressId,
          estimated_refund: estimated,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      for (const l of lines) {
        const ri = await tx
          .insertInto('return_items')
          .values({
            return_id: ret.id,
            order_item_id: l.row.id,
            quantity_requested: l.item.quantity,
            reason_code: l.item.reasonCode,
            comment: l.item.comment ?? null,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        if (l.item.evidenceFileIds.length) {
          const attached = await tx
            .updateTable('uploads')
            .set({ return_item_id: ri.id })
            .where('id', 'in', l.item.evidenceFileIds)
            .where('owner_id', '=', user.id)
            .where('return_item_id', 'is', null)
            .executeTakeFirst();
          if (Number(attached.numUpdatedRows) !== l.item.evidenceFileIds.length) {
            throw new AppError('VALIDATION_FAILED', 'One of the photos is not yours or is already used.', { fields: { evidenceFileIds: 'Invalid file' } });
          }
        }
      }
      await tx.insertInto('return_status_history').values({ return_id: ret.id, from_status: null, to_status: 'REQUESTED', actor_id: actor.id, actor_type: 'CUSTOMER' }).execute();
      await audit(tx, actor, 'return.requested', { type: 'return', id: returnNo }, { after: { orderNo: order.order_no, items: body.items.map((i) => ({ orderItemId: i.orderItemId, quantity: i.quantity, reason: i.reasonCode })), estimated } });
      await notify(tx, 'return_requested', user.id, { returnNo, orderNo: order.order_no }, `return_requested:${returnNo}`);

      const decision = decideAutoApproval({ estimatedRefund: estimated, reasonCodes: body.items.map((i) => i.reasonCode), policy });
      if (decision.autoApprove) {
        await tx.updateTable('return_items').set({ quantity_approved: sql`quantity_requested` }).where('return_id', '=', ret.id).execute();
        const approved = await transitionReturn(tx, ret, 'APPROVED', SYSTEM_ACTOR, { note: decision.why, patch: { decision_note: decision.why, decided_at: new Date() } });
        await this.afterApproval(tx, approved, user.id);
      } else {
        await transitionReturn(tx, ret, 'PENDING_REVIEW', SYSTEM_ACTOR, { note: decision.why });
      }
      return returnNo;
    });
    return this.detail(returnNo, { customerId: user.id });
  }

  /** US-02 AC6 / FR-RT-035: customer cancels before pickup. */
  async cancelByCustomer(customerId: string, returnNo: string, expectedVersion: number | null, reason: string | undefined, actor: Actor) {
    await this.db.transaction().execute(async (tx) => {
      const ret = await lockReturn(tx, { returnNo, customerId });
      checkVersion(ret, expectedVersion);
      if (!CUSTOMER_CANCELLABLE.includes(ret.status)) {
        throw new AppError('INVALID_STATE_TRANSITION', 'This return can no longer be cancelled because the item has been picked up.');
      }
      await this.releaseAll(tx, ret.id);
      await this.cancelLivePickup(tx, ret.id);
      await transitionReturn(tx, ret, 'CANCELLED', actor, { note: reason ?? 'Cancelled by customer', patch: { cancel_reason: reason ?? 'Cancelled by customer' } });
      await notify(tx, 'return_cancelled', customerId, { returnNo }, `return_cancelled:${returnNo}`);
    });
    return this.detail(returnNo, { customerId });
  }

  /** US-03: staff approval, optionally partial. */
  async approve(returnNo: string, expectedVersion: number, body: z.infer<typeof DecisionBody>, actor: Actor) {
    await this.db.transaction().execute(async (tx) => {
      const ret = await lockReturn(tx, { returnNo });
      checkVersion(ret, expectedVersion);
      if (ret.status !== 'PENDING_REVIEW') throw new AppError('INVALID_STATE_TRANSITION', `Only returns waiting for review can be approved (this one is ${ret.status}).`);
      const items = await tx.selectFrom('return_items').selectAll().where('return_id', '=', ret.id).execute();
      let approvedUnits = 0;
      for (const it of items) {
        const override = body.items?.find((x) => x.returnItemId === it.id);
        const qty = override ? override.quantityApproved : it.quantity_requested;
        if (qty > it.quantity_requested) throw new AppError('VALIDATION_FAILED', 'Approved quantity cannot exceed the requested quantity.', { returnItemId: it.id });
        await tx.updateTable('return_items').set({ quantity_approved: qty }).where('id', '=', it.id).execute();
        await releaseReturnQty(tx, it.order_item_id, it.quantity_requested - qty);
        approvedUnits += qty;
      }
      if (body.items?.some((x) => !items.find((it) => it.id === x.returnItemId))) {
        throw new AppError('VALIDATION_FAILED', 'One of the items is not part of this return.');
      }
      if (approvedUnits === 0) throw new AppError('VALIDATION_FAILED', 'Approve at least one unit, or reject the return instead.');
      const partial = items.some((it) => (body.items?.find((x) => x.returnItemId === it.id)?.quantityApproved ?? it.quantity_requested) < it.quantity_requested);
      const note = [partial ? 'Partially approved' : 'Approved', body.note].filter(Boolean).join(': ');
      const approved = await transitionReturn(tx, ret, 'APPROVED', actor, {
        note,
        patch: { decision_note: body.note ?? null, decided_by: actor.id, decided_at: new Date() },
      });
      await this.afterApproval(tx, approved, ret.customer_id);
    });
    return this.detail(returnNo, { staff: true });
  }

  async reject(returnNo: string, expectedVersion: number, body: z.infer<typeof RejectBody>, actor: Actor) {
    await this.db.transaction().execute(async (tx) => {
      const ret = await lockReturn(tx, { returnNo });
      checkVersion(ret, expectedVersion);
      if (ret.status !== 'PENDING_REVIEW') throw new AppError('INVALID_STATE_TRANSITION', `Only returns waiting for review can be rejected (this one is ${ret.status}).`);
      await this.releaseAll(tx, ret.id);
      await transitionReturn(tx, ret, 'REJECTED', actor, {
        note: `${body.reasonCode}: ${body.comment}`,
        patch: { rejection_reason: `${body.reasonCode}: ${body.comment}`, decided_by: actor.id, decided_at: new Date() },
      });
      await notify(tx, 'return_rejected', ret.customer_id, { returnNo, reason: body.comment }, `return_rejected:${returnNo}`);
    });
    return this.detail(returnNo, { staff: true });
  }

  // ───── queries ─────

  async list(filter: { customerId?: string; status?: string[]; q?: string; limit: number; cursor?: string }) {
    let q = this.db
      .selectFrom('returns as r')
      .innerJoin('orders as o', 'o.id', 'r.order_id')
      .innerJoin('users as u', 'u.id', 'r.customer_id')
      .select(['r.id', 'r.return_no', 'r.status', 'r.method', 'r.requested_at', 'r.updated_at', 'r.estimated_refund', 'r.version', 'o.order_no', 'u.name as customer_name'])
      .select((eb) => [eb.selectFrom('return_items').select((e) => e.fn.sum<string>('quantity_requested').as('n')).whereRef('return_id', '=', 'r.id').as('units')])
      .orderBy('r.requested_at', 'desc')
      .orderBy('r.id', 'desc')
      .limit(filter.limit + 1);
    if (filter.customerId) q = q.where('r.customer_id', '=', filter.customerId);
    if (filter.status?.length) q = q.where('r.status', 'in', filter.status);
    if (filter.q) {
      const term = `%${filter.q.trim()}%`;
      q = q.where((eb) => eb.or([eb('r.return_no', 'ilike', term), eb('o.order_no', 'ilike', term), eb('u.name', 'ilike', term)]));
    }
    if (filter.cursor) {
      const [ts, id] = decodeCursor(filter.cursor);
      q = q.where((eb) => eb.or([eb('r.requested_at', '<', new Date(ts)), eb.and([eb('r.requested_at', '=', new Date(ts)), eb('r.id', '<', id)])]));
    }
    const rows = await q.execute();
    const page = rows.slice(0, filter.limit);
    const last = page.at(-1);
    return {
      items: page.map((r) => ({
        returnNo: r.return_no,
        orderNo: r.order_no,
        status: r.status,
        label: RETURN_CUSTOMER_LABEL[r.status as ReturnStatus] ?? r.status,
        method: r.method,
        requestedAt: r.requested_at,
        /** When the return last moved: how long it has waited in its current queue. */
        updatedAt: r.updated_at,
        estimatedRefund: r.estimated_refund,
        units: Number(r.units ?? 0),
        customerName: filter.customerId ? undefined : r.customer_name,
        version: r.version,
      })),
      nextCursor: rows.length > filter.limit && last ? encodeCursor(last.requested_at, last.id) : null,
    };
  }

  async detail(returnNo: string, opts: { customerId?: string; staff?: boolean }) {
    let q = this.db.selectFrom('returns').selectAll().where('return_no', '=', returnNo);
    if (opts.customerId) q = q.where('customer_id', '=', opts.customerId);
    const ret = await q.executeTakeFirst();
    if (!ret) throw new AppError('NOT_FOUND', 'Return not found.');

    const [order, items, history, pickups, refund, address, customer] = await Promise.all([
      this.db.selectFrom('orders').select(['order_no', 'placed_at']).where('id', '=', ret.order_id).executeTakeFirstOrThrow(),
      this.db
        .selectFrom('return_items as ri')
        .innerJoin('order_items as oi', 'oi.id', 'ri.order_item_id')
        .innerJoin('return_reasons as rr', 'rr.code', 'ri.reason_code')
        .leftJoin('receipts as rc', 'rc.return_item_id', 'ri.id')
        .leftJoin('inspections as ins', 'ins.return_item_id', 'ri.id')
        .select([
          'ri.id', 'ri.order_item_id', 'ri.quantity_requested', 'ri.quantity_approved', 'ri.quantity_received', 'ri.reason_code', 'ri.comment',
          'ri.inspection_result', 'ri.refund_amount', 'oi.product_name', 'oi.sku', 'oi.unit_price', 'rr.label as reason_label',
          'rc.note as receipt_note', 'rc.received_at', 'ins.condition_code', 'ins.notes as inspection_notes', 'ins.inspected_at',
        ])
        .where('ri.return_id', '=', ret.id)
        .execute(),
      this.db.selectFrom('return_status_history').select(['from_status', 'to_status', 'actor_type', 'note', 'at']).where('return_id', '=', ret.id).orderBy('at').orderBy('id').execute(),
      this.db
        .selectFrom('pickups as p')
        .leftJoin('shipments as s', 's.id', 'p.shipment_id')
        .select(['p.status', 'p.provider', 'p.provider_ref', 'p.attempt_count', 'p.scheduled_for', 'p.last_error', 'p.created_at', 's.awb', 's.status as shipment_status'])
        .where('p.return_id', '=', ret.id)
        .orderBy('p.created_at', 'desc')
        .execute(),
      this.db.selectFrom('refunds').select(['refund_no', 'amount', 'status', 'created_at', 'confirmed_at', 'failure_reason']).where('return_id', '=', ret.id).executeTakeFirst(),
      ret.pickup_address_id ? this.db.selectFrom('addresses').selectAll().where('id', '=', ret.pickup_address_id).executeTakeFirst() : Promise.resolve(undefined),
      opts.staff ? this.db.selectFrom('users').select(['name', 'email', 'phone']).where('id', '=', ret.customer_id).executeTakeFirst() : Promise.resolve(undefined),
    ]);
    const evidence = items.length
      ? await this.db.selectFrom('uploads').select(['id', 'return_item_id', 'original_name', 'mime_type']).where('return_item_id', 'in', items.map((i) => i.id)).execute()
      : [];

    const showInternal = !!opts.staff;
    return {
      returnNo: ret.return_no,
      orderNo: order.order_no,
      status: ret.status,
      label: RETURN_CUSTOMER_LABEL[ret.status as ReturnStatus] ?? ret.status,
      method: ret.method,
      version: ret.version,
      requestedAt: ret.requested_at,
      closedAt: ret.closed_at,
      estimatedRefund: ret.estimated_refund,
      decisionNote: ret.decision_note,
      rejectionReason: showInternal ? ret.rejection_reason : (ret.rejection_reason?.replace(/^[A-Z_]+: /, '') ?? null),
      cancelReason: ret.cancel_reason,
      canCancel: CUSTOMER_CANCELLABLE.includes(ret.status),
      customer,
      pickupAddress: address ? { name: address.name, line1: address.line1, city: address.city, pincode: address.pincode, phone: address.phone } : null,
      items: items.map((i) => ({
        id: i.id,
        orderItemId: i.order_item_id,
        name: i.product_name,
        sku: i.sku,
        unitPrice: i.unit_price,
        quantityRequested: i.quantity_requested,
        quantityApproved: i.quantity_approved,
        quantityReceived: i.quantity_received,
        reasonCode: i.reason_code,
        reasonLabel: i.reason_label,
        comment: i.comment,
        inspectionResult: i.inspection_result,
        conditionCode: showInternal ? i.condition_code : undefined,
        inspectionNotes: showInternal ? i.inspection_notes : undefined,
        receiptNote: showInternal ? i.receipt_note : undefined,
        receivedAt: i.received_at,
        refundAmount: i.refund_amount,
        evidence: evidence.filter((e) => e.return_item_id === i.id).map((e) => ({ fileId: e.id, name: e.original_name, url: `/api/v1/files/${e.id}` })),
      })),
      pickups: pickups.map((p) => ({
        status: p.status,
        provider: p.provider,
        providerRef: showInternal ? p.provider_ref : undefined,
        awb: p.awb,
        shipmentStatus: p.shipment_status,
        attempts: p.attempt_count,
        scheduledFor: p.scheduled_for,
        lastError: showInternal ? p.last_error : undefined,
      })),
      refund: refund
        ? { refundNo: refund.refund_no, amount: refund.amount, status: refund.status, createdAt: refund.created_at, confirmedAt: refund.confirmed_at, failureReason: showInternal ? refund.failure_reason : undefined }
        : null,
      timeline: history
        .filter((h) => showInternal || h.to_status !== 'REQUESTED' || h.from_status === null)
        .map((h) => ({
          from: h.from_status,
          to: h.to_status,
          label: RETURN_CUSTOMER_LABEL[h.to_status as ReturnStatus] ?? h.to_status,
          actor: h.actor_type,
          note: showInternal ? h.note : ['REJECTED', 'CANCELLED', 'SENT_BACK'].includes(h.to_status) ? (h.note?.replace(/^[A-Z_]+: /, '') ?? null) : null,
          at: h.at,
        })),
    };
  }

  // ───── internals ─────

  private async afterApproval(tx: Tx, ret: { id: string; return_no: string; method: string }, customerId: string) {
    await emit(tx, 'ReturnApproved', { type: 'return', id: ret.id }, { returnId: ret.id, method: ret.method });
    await notify(tx, 'return_approved', customerId, { returnNo: ret.return_no, method: ret.method }, `return_approved:${ret.return_no}`);
  }

  /** Releases every reserved unit of a return back to the ledger. */
  async releaseAll(tx: Tx, returnId: string) {
    const items = await tx.selectFrom('return_items').selectAll().where('return_id', '=', returnId).execute();
    for (const it of items) await releaseReturnQty(tx, it.order_item_id, it.quantity_approved ?? it.quantity_requested);
  }

  /** Marks any live pickup cancelled and asks the worker to tell the courier. */
  async cancelLivePickup(tx: Tx, returnId: string) {
    const live = await tx
      .updateTable('pickups')
      .set({ status: 'CANCELLED' })
      .where('return_id', '=', returnId)
      .where('status', 'in', ['REQUESTED', 'SCHEDULED'])
      .returning(['id', 'provider_ref'])
      .executeTakeFirst();
    if (live?.provider_ref) await emit(tx, 'PickupCancelRequested', { type: 'pickup', id: live.id }, { pickupId: live.id });
  }

  private itemRows(ex: Executor, orderId: string) {
    return ex
      .selectFrom('order_items as i')
      .innerJoin('order_item_ledger as l', 'l.order_item_id', 'i.id')
      .selectAll('i')
      .select(['l.delivered_qty', 'l.active_return_qty', 'l.returned_qty', 'l.refunded_units'])
      .select((eb) => [
        eb
          .selectFrom('shipments as s')
          .innerJoin('shipment_items as si', 'si.shipment_id', 's.id')
          .select((e) => e.fn.max('s.delivered_at').as('d'))
          .whereRef('si.order_item_id', '=', 'i.id')
          .where('s.direction', '=', 'OUTBOUND')
          .where('s.status', '=', 'DELIVERED')
          .as('delivered_at'),
      ])
      .where('i.order_id', '=', orderId)
      .orderBy('i.line_no')
      .execute()
      .then((rows) => rows.map((r) => ({ ...r, delivered_at: r.delivered_at ? new Date(r.delivered_at as unknown as string) : null })));
  }
}

export { fromPaise, toPaise };
