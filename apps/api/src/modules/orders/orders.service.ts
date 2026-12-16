import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { RETURN_CUSTOMER_LABEL, type ReturnStatus } from '@otr/contracts';
import { AppError } from '../../common/app-error.js';
import { audit, nextNumber, type Actor, type Db } from '../../common/db-helpers.js';
import { DB } from '../../common/tokens.js';
import { fromPaise, sumMoney, toPaise } from '../../domain/money.js';
import { refundForUnits } from '../../domain/refund-calc.js';
import { cancelQty, claimRefundUnits } from '../shared/ledger.js';
import { notify, recomputeOrderStatus } from '../shared/workflow.js';
import { RefundsService, decodeCursor, encodeCursor } from '../refunds/refunds.service.js';

export const CancelOrderBody = z.object({
  reason: z.string().trim().min(3, 'Please tell us why (at least 3 characters).').max(300),
  /** Omit to cancel everything that hasn't shipped. */
  items: z
    .array(z.object({ orderItemId: z.uuid(), quantity: z.number().int().min(1).max(999) }))
    .min(1)
    .refine((xs) => new Set(xs.map((x) => x.orderItemId)).size === xs.length, 'Each item may appear only once.')
    .optional(),
});

@Injectable()
export class OrdersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly refunds: RefundsService,
  ) {}

  async list(filter: { customerId?: string; q?: string; status?: string; limit: number; cursor?: string }) {
    let q = this.db
      .selectFrom('orders as o')
      .innerJoin('users as u', 'u.id', 'o.customer_id')
      .select(['o.id', 'o.order_no', 'o.status', 'o.placed_at', 'o.grand_total', 'o.currency', 'u.name as customer_name', 'u.email as customer_email'])
      .select((eb) => [
        eb.selectFrom('order_items').select((e) => e.fn.countAll<string>().as('n')).whereRef('order_id', '=', 'o.id').as('item_count'),
        eb.selectFrom('order_items').select('product_name').whereRef('order_id', '=', 'o.id').orderBy('line_no').limit(1).as('first_item'),
        eb
          .exists(eb.selectFrom('order_payments as p').select('p.id').whereRef('p.order_id', '=', 'o.id').where('p.status', '=', 'PENDING').where('p.method', '!=', 'COD'))
          .as('pending_payment'),
      ])
      .orderBy('o.placed_at', 'desc')
      .orderBy('o.id', 'desc')
      .limit(filter.limit + 1);
    if (filter.customerId) q = q.where('o.customer_id', '=', filter.customerId);
    if (filter.status) q = q.where('o.status', '=', filter.status);
    if (filter.q) {
      const term = `%${filter.q.trim()}%`;
      q = q.where((eb) => eb.or([eb('o.order_no', 'ilike', term), eb('u.email', 'ilike', term), eb('u.name', 'ilike', term)]));
    }
    if (filter.cursor) {
      const [ts, id] = decodeCursor(filter.cursor);
      q = q.where((eb) => eb.or([eb('o.placed_at', '<', new Date(ts)), eb.and([eb('o.placed_at', '=', new Date(ts)), eb('o.id', '<', id)])]));
    }
    const rows = await q.execute();
    const page = rows.slice(0, filter.limit);
    const last = page.at(-1);
    return {
      items: page.map((o) => ({
        orderNo: o.order_no,
        status: o.status,
        placedAt: o.placed_at,
        grandTotal: o.grand_total,
        currency: o.currency,
        itemCount: Number(o.item_count ?? 0),
        firstItemName: o.first_item ?? null,
        pendingPayment: !!o.pending_payment && o.status !== 'CANCELLED',
        customerName: filter.customerId ? undefined : o.customer_name,
        customerEmail: filter.customerId ? undefined : o.customer_email,
      })),
      nextCursor: rows.length > filter.limit && last ? encodeCursor(last.placed_at, last.id) : null,
    };
  }

  /** Full order view. Customers pass their own id: anything else is "not found" (no IDOR, TC-SEC-001). */
  async detail(orderNo: string, opts: { customerId?: string; staff?: boolean }) {
    let q = this.db.selectFrom('orders').selectAll().where('order_no', '=', orderNo);
    if (opts.customerId) q = q.where('customer_id', '=', opts.customerId);
    const order = await q.executeTakeFirst();
    if (!order) throw new AppError('NOT_FOUND', 'Order not found.');

    const [address, items, payments, shipments, history, returns, refunds, customer] = await Promise.all([
      this.db.selectFrom('addresses').selectAll().where('id', '=', order.shipping_address_id).executeTakeFirstOrThrow(),
      this.db
        .selectFrom('order_items as i')
        .innerJoin('order_item_ledger as l', 'l.order_item_id', 'i.id')
        .selectAll('i')
        .select(['l.ordered_qty', 'l.shipped_qty', 'l.delivered_qty', 'l.cancelled_qty', 'l.active_return_qty', 'l.returned_qty'])
        .where('i.order_id', '=', order.id)
        .orderBy('i.line_no')
        .execute(),
      this.db.selectFrom('order_payments').selectAll().where('order_id', '=', order.id).orderBy('created_at').execute(),
      this.db
        .selectFrom('shipments')
        .selectAll()
        .where('order_id', '=', order.id)
        .$if(!opts.staff, (qb) => qb.where('direction', '=', 'OUTBOUND'))
        .orderBy('created_at')
        .execute(),
      this.db.selectFrom('order_status_history').select(['from_status', 'to_status', 'note', 'at']).where('order_id', '=', order.id).orderBy('at').orderBy('id').execute(),
      this.db.selectFrom('returns').select(['return_no', 'status', 'requested_at', 'estimated_refund']).where('order_id', '=', order.id).orderBy('requested_at', 'desc').execute(),
      this.db
        .selectFrom('refunds as r')
        .leftJoin('returns as ret', 'ret.id', 'r.return_id')
        .select(['r.refund_no', 'r.amount', 'r.status', 'r.source_type', 'r.created_at', 'r.confirmed_at', 'ret.return_no'])
        .where('r.order_id', '=', order.id)
        .orderBy('r.created_at', 'desc')
        .execute(),
      this.db.selectFrom('users').select(['name', 'email', 'phone']).where('id', '=', order.customer_id).executeTakeFirstOrThrow(),
    ]);

    const shipmentIds = shipments.map((s) => s.id);
    const [shipItems, events] = shipmentIds.length
      ? await Promise.all([
          this.db.selectFrom('shipment_items').selectAll().where('shipment_id', 'in', shipmentIds).execute(),
          this.db
            .selectFrom('tracking_events')
            .select(['shipment_id', 'status', 'provider_status', 'description', 'location', 'event_at'])
            .where('shipment_id', 'in', shipmentIds)
            .orderBy('event_at', 'desc')
            .orderBy('id', 'desc')
            .execute(),
        ])
      : [[], []];

    const paid = payments.some((p) => p.status === 'CAPTURED' || p.method === 'COD');
    const pendingPayment = order.status !== 'CANCELLED' && payments.some((p) => p.status === 'PENDING' && p.method !== 'COD');
    const cancelledValue = pendingPayment ? await this.db.selectFrom('cancellations').select('refund_amount').where('order_id', '=', order.id).execute() : [];
    return {
      orderNo: order.order_no,
      status: order.status,
      placedAt: order.placed_at,
      currency: order.currency,
      version: order.version,
      totals: {
        subtotal: order.subtotal,
        discount: order.discount_total,
        tax: order.tax_total,
        shipping: order.shipping_total,
        grandTotal: order.grand_total,
      },
      customer: opts.staff ? customer : undefined,
      shippingAddress: {
        name: address.name,
        line1: address.line1,
        line2: address.line2,
        city: address.city,
        state: address.state,
        pincode: address.pincode,
        phone: address.phone,
      },
      payment: {
        methods: payments.map((p) => ({ method: p.method, provider: p.provider, status: p.status, amount: p.captured_amount, refunded: p.refunded_amount })),
        paid: sumMoney(payments.filter((p) => p.status === 'CAPTURED').map((p) => p.captured_amount)),
        refunded: sumMoney(payments.map((p) => p.refunded_amount)),
        pendingPayment,
        /** What the customer still has to pay online: the total minus anything cancelled before paying. */
        amountDue: pendingPayment ? fromPaise(toPaise(order.grand_total) - cancelledValue.reduce((a, c) => a + toPaise(c.refund_amount), 0n)) : '0.00',
        cashOnDelivery: payments.some((p) => p.method === 'COD'),
      },
      items: items.map((i) => ({
        id: i.id,
        lineNo: i.line_no,
        sku: i.sku,
        name: i.product_name,
        category: i.category_code,
        isReturnable: i.is_returnable,
        unitPrice: i.unit_price,
        quantity: i.quantity,
        discount: i.discount_amount,
        tax: i.tax_amount,
        lineTotal: i.line_total,
        qty: {
          ordered: i.ordered_qty,
          shipped: i.shipped_qty,
          delivered: i.delivered_qty,
          cancelled: i.cancelled_qty,
          inReturn: i.active_return_qty,
          returned: i.returned_qty,
        },
        cancellableQty: paid || order.status === 'PLACED' ? i.ordered_qty - i.shipped_qty - i.cancelled_qty : 0,
      })),
      shipments: shipments.map((s) => ({
        id: s.id,
        direction: s.direction,
        carrier: s.carrier,
        awb: s.awb,
        status: s.status,
        exceptionStatus: s.exception_status,
        eta: s.eta,
        deliveredAt: s.delivered_at,
        lastEventAt: s.last_event_at,
        items: shipItems.filter((x) => x.shipment_id === s.id).map((x) => ({ orderItemId: x.order_item_id, quantity: x.quantity })),
        events: events
          .filter((e) => e.shipment_id === s.id)
          .map((e) => ({ status: e.status, providerStatus: e.provider_status, description: e.description, location: e.location, eventAt: e.event_at })),
      })),
      timeline: history.map((h) => ({ from: h.from_status, to: h.to_status, note: h.note, at: h.at })),
      returns: returns.map((r) => ({
        returnNo: r.return_no,
        status: r.status,
        label: RETURN_CUSTOMER_LABEL[r.status as ReturnStatus] ?? r.status,
        requestedAt: r.requested_at,
        estimatedRefund: r.estimated_refund,
      })),
      refunds: refunds.map((r) => ({
        refundNo: r.refund_no,
        amount: r.amount,
        status: r.status,
        sourceType: r.source_type,
        returnNo: r.return_no,
        createdAt: r.created_at,
        confirmedAt: r.confirmed_at,
      })),
    };
  }

  /**
   * Tracking without sign-in: the order number plus the email it was placed with.
   * Returns null when they don't match. Only what a courier label would already show
   * is included: no prices, payment details, street address, phone or returns.
   */
  async publicTrack(orderNo: string, email: string) {
    const owner = await this.db
      .selectFrom('orders as o')
      .innerJoin('users as u', 'u.id', 'o.customer_id')
      .select('o.customer_id')
      .where('o.order_no', '=', orderNo)
      .where('u.email', '=', email)
      .executeTakeFirst();
    if (!owner) return null;
    const o = await this.detail(orderNo, { customerId: owner.customer_id });
    return {
      orderNo: o.orderNo,
      status: o.status,
      placedAt: o.placedAt,
      pendingPayment: o.payment.pendingPayment,
      deliverTo: { city: o.shippingAddress.city },
      items: o.items.map((i) => ({ name: i.name, quantity: i.quantity, qty: i.qty })),
      shipments: o.shipments.map((s) => ({
        status: s.status,
        exceptionStatus: s.exceptionStatus,
        awb: s.awb,
        eta: s.eta,
        deliveredAt: s.deliveredAt,
        lastEventAt: s.lastEventAt,
        items: s.items.map((x) => ({ name: o.items.find((i) => i.id === x.orderItemId)?.name ?? 'Item', quantity: x.quantity })),
        events: s.events.map((e) => ({ status: e.status, description: e.description, location: e.location, eventAt: e.eventAt })),
      })),
    };
  }

  /** US-07: cancel unshipped items (or everything unshipped) and refund what was paid for them. */
  async cancel(customerId: string, orderNo: string, body: z.infer<typeof CancelOrderBody>, actor: Actor) {
    await this.db.transaction().execute(async (tx) => {
      const order = await tx.selectFrom('orders').selectAll().where('order_no', '=', orderNo).where('customer_id', '=', customerId).forUpdate().executeTakeFirst();
      if (!order) throw new AppError('NOT_FOUND', 'Order not found.');

      const lines = await tx
        .selectFrom('order_items as i')
        .innerJoin('order_item_ledger as l', 'l.order_item_id', 'i.id')
        .select(['i.id', 'i.sku', 'i.line_total', 'i.quantity', 'i.product_name', 'l.shipped_qty', 'l.cancelled_qty'])
        .where('i.order_id', '=', order.id)
        .execute();

      const wanted = body.items ?? lines.map((l) => ({ orderItemId: l.id, quantity: l.quantity - l.shipped_qty - l.cancelled_qty })).filter((x) => x.quantity > 0);
      if (!wanted.length) throw new AppError('ORDER_NOT_CANCELLABLE', 'Nothing left to cancel: every item has shipped or was cancelled.');

      const cancellationNo = await nextNumber(tx, 'cancellation_no_seq', 'CAN');
      const perItem: Array<{ orderItemId: string; quantity: number; refund: string }> = [];
      for (const w of wanted) {
        const line = lines.find((l) => l.id === w.orderItemId);
        if (!line) throw new AppError('NOT_FOUND', 'Item not found on this order.', { orderItemId: w.orderItemId });
        await cancelQty(tx, line.id, w.quantity);
        // Cancelled units go back on sale (no-op for items that aren't in the catalogue).
        await tx.updateTable('products').set({ stock: sql`stock + ${w.quantity}` }).where('sku', '=', line.sku).execute();
        const before = await claimRefundUnits(tx, line.id, w.quantity);
        perItem.push({
          orderItemId: line.id,
          quantity: w.quantity,
          refund: refundForUnits({ lineTotal: line.line_total, quantity: line.quantity, alreadyRefundedUnits: before, units: w.quantity }),
        });
      }

      // Cancelling the whole order also refunds shipping.
      const after = await tx
        .selectFrom('order_item_ledger as l')
        .innerJoin('order_items as i', 'i.id', 'l.order_item_id')
        .select(['l.ordered_qty', 'l.cancelled_qty'])
        .where('i.order_id', '=', order.id)
        .execute();
      const fullyCancelled = after.every((l) => l.cancelled_qty === l.ordered_qty);
      const shipping = fullyCancelled ? order.shipping_total : '0.00';
      const total = fromPaise(perItem.reduce((a, p) => a + toPaise(p.refund), 0n) + toPaise(shipping));

      const cancellation = await tx
        .insertInto('cancellations')
        .values({ cancellation_no: cancellationNo, order_id: order.id, requested_by: actor.id!, reason: body.reason, refund_amount: total })
        .returning('id')
        .executeTakeFirstOrThrow();
      await tx
        .insertInto('cancellation_items')
        .values(perItem.map((p) => ({ cancellation_id: cancellation.id, order_item_id: p.orderItemId, quantity: p.quantity, refund_amount: p.refund })))
        .execute();
      await audit(tx, actor, 'order.cancelled', { type: 'order', id: orderNo }, { after: { cancellationNo, items: perItem, shippingRefunded: shipping }, reason: body.reason });
      await recomputeOrderStatus(tx, order.id, actor, `Cancellation ${cancellationNo}: ${body.reason}`);
      await this.refunds.createRefund(tx, { orderId: order.id, customerId, sourceType: 'CANCELLATION', cancellationId: cancellation.id, amount: total }, actor);
      await notify(tx, 'order_cancelled', customerId, { orderNo, cancellationNo, amount: total }, `order_cancelled:${cancellationNo}`);
    });
    return this.detail(orderNo, { customerId });
  }
}
