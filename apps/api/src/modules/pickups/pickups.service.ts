import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import { AppError } from '../../common/app-error.js';
import { audit, emit, SYSTEM_ACTOR, type Actor, type Db, type Tx } from '../../common/db-helpers.js';
import { CONFIG, DB } from '../../common/tokens.js';
import type { AppConfig } from '../../config.js';
import { COURIER, type CourierGateway } from '../../integrations/courier/courier-gateway.js';
import { lockReturn, notify, transitionReturn } from '../shared/workflow.js';
import { ReturnsService } from '../returns/returns.service.js';

/** US-04: book, reschedule and cancel return pickups with the courier. */
@Injectable()
export class PickupsService {
  private readonly log = new Logger('Pickups');
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(COURIER) private readonly courier: CourierGateway,
    @Inject(CONFIG) private readonly cfg: AppConfig,
    private readonly returns: ReturnsService,
  ) {}

  /** Worker: books a pickup for an approved PICKUP return. Idempotent: one live pickup per return. */
  async book(returnId: string) {
    const prep = await this.db.transaction().execute(async (tx) => {
      const ret = await lockReturn(tx, { id: returnId });
      if (ret.method !== 'PICKUP' || ret.status !== 'APPROVED') return null;
      const existing = await tx.selectFrom('pickups').selectAll().where('return_id', '=', ret.id).where('status', 'in', ['REQUESTED', 'SCHEDULED']).executeTakeFirst();
      if (existing?.status === 'SCHEDULED') return null;
      const pickup =
        existing ??
        (await tx.insertInto('pickups').values({ return_id: ret.id, provider: this.courier.code, status: 'REQUESTED' }).returningAll().executeTakeFirstOrThrow());
      return { ret, pickupId: pickup.id };
    });
    if (!prep) return;
    const { ret } = prep;

    const [order, address, user, items] = await Promise.all([
      this.db.selectFrom('orders').select(['order_no', 'placed_at']).where('id', '=', ret.order_id).executeTakeFirstOrThrow(),
      this.db.selectFrom('addresses').selectAll().where('id', '=', ret.pickup_address_id!).executeTakeFirstOrThrow(),
      this.db.selectFrom('users').select(['email']).where('id', '=', ret.customer_id).executeTakeFirstOrThrow(),
      this.db
        .selectFrom('return_items as ri')
        .innerJoin('order_items as oi', 'oi.id', 'ri.order_item_id')
        .select(['ri.order_item_id', 'ri.quantity_approved', 'oi.sku', 'oi.product_name', 'oi.unit_price'])
        .where('ri.return_id', '=', ret.id)
        .execute(),
    ]);

    let booking;
    try {
      booking = await this.courier.createReturnPickup({
        returnNo: ret.return_no,
        orderNo: order.order_no,
        orderDate: new Date(order.placed_at),
        pickup: { ...address, email: user.email },
        items: items.filter((i) => (i.quantity_approved ?? 0) > 0).map((i) => ({ sku: i.sku, name: i.product_name, units: i.quantity_approved!, sellingPrice: i.unit_price })),
        subTotal: ret.estimated_refund,
      });
    } catch (err) {
      await this.db.updateTable('pickups').set({ last_error: (err as Error).message.slice(0, 500) }).where('id', '=', prep.pickupId).execute();
      throw err; // the job retries with backoff; staff can also retry from the return screen
    }

    await this.db.transaction().execute(async (tx) => {
      const current = await lockReturn(tx, { id: ret.id });
      if (current.status !== 'APPROVED') {
        // Cancelled while we were booking: undo with the courier.
        await emit(tx, 'PickupCancelRequested', { type: 'pickup', id: prep.pickupId }, { pickupId: prep.pickupId, providerRef: booking.providerRef });
        await tx.updateTable('pickups').set({ status: 'CANCELLED', provider_ref: booking.providerRef }).where('id', '=', prep.pickupId).execute();
        return;
      }
      const shipment = await tx
        .insertInto('shipments')
        .values({
          order_id: current.order_id,
          direction: 'RETURN',
          return_id: current.id,
          carrier: this.courier.code,
          awb: booking.awb,
          provider_shipment_id: booking.providerShipmentId,
          status: 'CREATED',
          status_rank: 10,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const units = items.filter((i) => (i.quantity_approved ?? 0) > 0);
      if (units.length) {
        await tx.insertInto('shipment_items').values(units.map((i) => ({ shipment_id: shipment.id, order_item_id: i.order_item_id, quantity: i.quantity_approved! }))).execute();
      }
      await tx
        .updateTable('pickups')
        .set({ status: 'SCHEDULED', provider_ref: booking.providerRef, shipment_id: shipment.id, scheduled_for: booking.scheduledFor, last_error: null, attempt_count: sql`attempt_count + 1` })
        .where('id', '=', prep.pickupId)
        .execute();
      await transitionReturn(tx, current, 'PICKUP_SCHEDULED', { ...SYSTEM_ACTOR, role: 'COURIER', type: 'COURIER' }, { note: `Pickup ${booking.awb} on ${booking.scheduledFor}` });
      await notify(tx, 'pickup_scheduled', current.customer_id, { returnNo: current.return_no, awb: booking.awb, date: booking.scheduledFor }, `pickup_scheduled:${current.return_no}:${booking.awb}`);
    });
  }

  /** Courier reported a failed pickup attempt (FR-RT-047): retry, or cancel after the policy limit. */
  async onFailedAttempt(tx: Tx, shipmentId: string, description: string | null) {
    const pickup = await tx.selectFrom('pickups').selectAll().where('shipment_id', '=', shipmentId).where('status', '=', 'SCHEDULED').forUpdate().executeTakeFirst();
    if (!pickup) return;
    let ret = await lockReturn(tx, { id: pickup.return_id });
    if (ret.status !== 'PICKUP_SCHEDULED') return;
    const policy = await tx.selectFrom('return_policies').select('max_pickup_attempts').where('id', '=', ret.policy_id).executeTakeFirstOrThrow();
    const courierActor: Actor = { id: null, role: 'COURIER', type: 'COURIER' };
    const note = `Pickup attempt ${pickup.attempt_count} failed${description ? `: ${description}` : ''}`;
    ret = await transitionReturn(tx, ret, 'PICKUP_FAILED', courierActor, { note });

    if (pickup.attempt_count >= policy.max_pickup_attempts) {
      await tx.updateTable('pickups').set({ status: 'FAILED', last_error: note }).where('id', '=', pickup.id).execute();
      await this.returns.releaseAll(tx, ret.id);
      await emit(tx, 'PickupCancelRequested', { type: 'pickup', id: pickup.id }, { pickupId: pickup.id });
      const reason = `Cancelled after ${pickup.attempt_count} failed pickup attempts`;
      await transitionReturn(tx, ret, 'CANCELLED', SYSTEM_ACTOR, { note: reason, patch: { cancel_reason: reason } });
      await notify(tx, 'pickup_failed', ret.customer_id, { returnNo: ret.return_no, cancelled: true, attempts: pickup.attempt_count }, `pickup_failed:${ret.return_no}:final`);
    } else {
      await emit(tx, 'PickupRescheduleRequested', { type: 'pickup', id: pickup.id }, { pickupId: pickup.id });
      await notify(tx, 'pickup_failed', ret.customer_id, { returnNo: ret.return_no, cancelled: false, attempts: pickup.attempt_count }, `pickup_failed:${ret.return_no}:${pickup.attempt_count}`);
    }
  }

  /** Worker: books the next attempt after a failure. */
  async reschedule(pickupId: string) {
    const pickup = await this.db.selectFrom('pickups').selectAll().where('id', '=', pickupId).executeTakeFirst();
    if (!pickup || pickup.status !== 'SCHEDULED' || !pickup.provider_ref) return;
    const shipment = pickup.shipment_id ? await this.db.selectFrom('shipments').select('awb').where('id', '=', pickup.shipment_id).executeTakeFirst() : undefined;
    const { scheduledFor } = await this.courier.reschedulePickup({ providerRef: pickup.provider_ref, awb: shipment?.awb ?? null });
    await this.db.transaction().execute(async (tx) => {
      const ret = await lockReturn(tx, { id: pickup.return_id });
      if (ret.status !== 'PICKUP_FAILED') return;
      await tx.updateTable('pickups').set({ scheduled_for: scheduledFor, attempt_count: sql`attempt_count + 1` }).where('id', '=', pickup.id).execute();
      await transitionReturn(tx, ret, 'PICKUP_SCHEDULED', { id: null, role: 'COURIER', type: 'COURIER' }, { note: `Pickup re-attempt on ${scheduledFor}` });
    });
  }

  /** Worker: tells the courier a pickup is no longer needed. Best effort; logged on failure. */
  async cancelWithCourier(pickupId: string, providerRef?: string) {
    const pickup = await this.db.selectFrom('pickups').select(['provider_ref']).where('id', '=', pickupId).executeTakeFirst();
    const ref = providerRef ?? pickup?.provider_ref;
    if (!ref) return;
    await this.courier.cancelPickup({ providerRef: ref });
  }

  /** Staff: retry a pickup booking that failed (e.g. courier API down). */
  async retryBooking(returnNo: string, actor: Actor) {
    await this.db.transaction().execute(async (tx) => {
      const ret = await lockReturn(tx, { returnNo });
      if (ret.status !== 'APPROVED' || ret.method !== 'PICKUP') {
        throw new AppError('INVALID_STATE_TRANSITION', 'Only approved pickup returns without a booked pickup can be retried.');
      }
      await audit(tx, actor, 'pickup.retry_requested', { type: 'return', id: returnNo });
      await emit(tx, 'ReturnApproved', { type: 'return', id: ret.id }, { returnId: ret.id, method: ret.method, retry: true });
    });
    return this.returns.detail(returnNo, { staff: true });
  }

  get warehousePincode() {
    return this.cfg.WAREHOUSE_PINCODE;
  }
}
