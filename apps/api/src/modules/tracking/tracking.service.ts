import { collectCashOnDelivery } from '../shared/cod.js';
import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import { SHIPMENT_STATUS_RANK } from '@otr/contracts';
import { emit, type Actor, type Db, type Tx } from '../../common/db-helpers.js';
import { DB } from '../../common/tokens.js';
import { applyTrackingEvent, normalizeStatus, trackingDedupeKey } from '../../domain/tracking.js';
import { COURIER, type CourierGateway } from '../../integrations/courier/courier-gateway.js';
import { lockReturn, notify, recomputeOrderStatus, transitionReturn } from '../shared/workflow.js';
import { PickupsService } from '../pickups/pickups.service.js';
import { RefundsService } from '../refunds/refunds.service.js';
import { mapRazorpayStatus } from '../../integrations/payments/razorpay.gateway.js';

export interface CourierEvent {
  provider: 'SIMULATOR' | 'SHIPROCKET';
  awb: string;
  providerStatus: string;
  description?: string | null;
  location?: string | null;
  eventAt: string;
  providerEventId?: string | null;
}

const COURIER_ACTOR: Actor = { id: null, role: 'COURIER', type: 'COURIER' };

/**
 * Webhook pipeline (review doc §8): the HTTP handler only verifies, stores the raw event
 * (unique per provider + event ID) and enqueues; this service does the work in the worker.
 */
@Injectable()
export class TrackingService {
  private readonly log = new Logger('Tracking');
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(COURIER) private readonly courier: CourierGateway,
    private readonly pickups: PickupsService,
    private readonly refunds: RefundsService,
  ) {}

  /** Stores a webhook once. Returns false for a duplicate (still answered 200). */
  async receive(provider: string, externalEventId: string, eventType: string | null, payload: unknown): Promise<boolean> {
    return this.db.transaction().execute(async (tx) => {
      const row = await tx
        .insertInto('webhook_events')
        .values({ provider, external_event_id: externalEventId, event_type: eventType, payload: JSON.stringify(payload) })
        .onConflict((oc) => oc.columns(['provider', 'external_event_id']).doNothing())
        .returning('id')
        .executeTakeFirst();
      if (!row) return false;
      await emit(tx, 'WebhookReceived', { type: 'webhook', id: row.id }, { webhookEventId: row.id });
      return true;
    });
  }

  /** Worker: processes one stored webhook. */
  async processWebhook(webhookEventId: string) {
    const ev = await this.db.selectFrom('webhook_events').selectAll().where('id', '=', webhookEventId).executeTakeFirst();
    if (!ev || ev.status !== 'RECEIVED') return;
    let status: 'PROCESSED' | 'IGNORED' = 'PROCESSED';
    try {
      if (ev.provider === 'RAZORPAY') {
        status = (await this.processRazorpay(ev.payload as RazorpayWebhook)) ? 'PROCESSED' : 'IGNORED';
      } else {
        status = (await this.applyCourierEvent(ev.payload as CourierEvent)) ? 'PROCESSED' : 'IGNORED';
      }
      await this.db.updateTable('webhook_events').set({ status, processed_at: new Date(), error: null }).where('id', '=', ev.id).execute();
    } catch (err) {
      await this.db.updateTable('webhook_events').set({ error: (err as Error).message.slice(0, 500) }).where('id', '=', ev.id).execute();
      throw err; // retried by the job queue, then dead-lettered
    }
  }

  private async processRazorpay(body: RazorpayWebhook): Promise<boolean> {
    const refund = body.payload?.refund?.entity;
    if (!body.event?.startsWith('refund.') || !refund?.id) return false;
    return this.refunds.applyProviderUpdate({
      providerRefundId: refund.id,
      receipt: refund.receipt ?? null,
      status: mapRazorpayStatus(refund.status),
      raw: refund,
    });
  }

  /** Applies a courier scan to its shipment, then to the order or return it belongs to. */
  async applyCourierEvent(e: CourierEvent): Promise<boolean> {
    const normalized = normalizeStatus(e.provider, e.providerStatus);
    const eventAt = new Date(e.eventAt);
    if (Number.isNaN(eventAt.getTime())) return false;
    return this.db.transaction().execute(async (tx) => {
      const shipment = await tx.selectFrom('shipments').selectAll().where('awb', '=', e.awb).forUpdate().executeTakeFirst();
      if (!shipment) return false;
      const dedupeKey = e.providerEventId ? `${e.provider}:${e.providerEventId}` : trackingDedupeKey(e.provider, e.awb, e.providerStatus, eventAt);
      const inserted = await tx
        .insertInto('tracking_events')
        .values({
          shipment_id: shipment.id,
          dedupe_key: dedupeKey,
          provider_status: e.providerStatus,
          status: normalized ?? 'UNKNOWN',
          description: e.description ?? null,
          location: e.location ?? null,
          event_at: eventAt,
        })
        .onConflict((oc) => oc.column('dedupe_key').doNothing())
        .returning('id')
        .executeTakeFirst();
      if (!inserted || !normalized) return !!inserted; // duplicate, or a status we only show in history

      const decision = applyTrackingEvent(
        { status: shipment.status, statusRank: shipment.status_rank, lastEventAt: shipment.last_event_at },
        { status: normalized, eventAt },
      );
      const lastEventAt = !shipment.last_event_at || eventAt > shipment.last_event_at ? eventAt : shipment.last_event_at;
      await tx
        .updateTable('shipments')
        .set({
          ...(decision.advance ? { status: normalized, status_rank: SHIPMENT_STATUS_RANK[normalized] } : {}),
          ...(decision.advance && normalized === 'DELIVERED' ? { delivered_at: eventAt } : {}),
          ...(decision.exception !== undefined ? { exception_status: decision.exception } : {}),
          last_event_at: lastEventAt,
          version: shipment.version + 1,
        })
        .where('id', '=', shipment.id)
        .execute();

      if (shipment.direction === 'OUTBOUND') await this.onOutbound(tx, shipment, normalized, decision);
      else await this.onReturnLeg(tx, shipment, normalized, decision, e.description ?? null);
      return true;
    });
  }

  private async onOutbound(
    tx: Tx,
    shipment: { id: string; order_id: string; awb: string | null },
    status: string,
    decision: { advance: boolean; exception: string | null | undefined },
  ) {
    const order = await tx.selectFrom('orders').select(['order_no', 'customer_id']).where('id', '=', shipment.order_id).executeTakeFirstOrThrow();
    if (decision.advance && status === 'DELIVERED') {
      const items = await tx.selectFrom('shipment_items').selectAll().where('shipment_id', '=', shipment.id).execute();
      for (const it of items) {
        await tx.updateTable('order_item_ledger').set({ delivered_qty: sql`delivered_qty + ${it.quantity}` }).where('order_item_id', '=', it.order_item_id).execute();
      }
      const orderStatus = await recomputeOrderStatus(tx, shipment.order_id, COURIER_ACTOR, `Shipment ${shipment.awb} delivered`);
      await collectCashOnDelivery(tx, shipment.order_id, shipment.id, orderStatus, new Date());
      await notify(tx, 'shipment_delivered', order.customer_id, { orderNo: order.order_no, awb: shipment.awb }, `shipment_delivered:${shipment.id}`);
    } else if (decision.advance && status === 'OUT_FOR_DELIVERY') {
      await notify(tx, 'shipment_out_for_delivery', order.customer_id, { orderNo: order.order_no, awb: shipment.awb }, `shipment_ofd:${shipment.id}`);
    } else if (decision.exception === 'DELAYED') {
      await notify(tx, 'shipment_delayed', order.customer_id, { orderNo: order.order_no, awb: shipment.awb }, `shipment_delayed:${shipment.id}:${new Date().toISOString().slice(0, 10)}`);
    }
  }

  private async onReturnLeg(
    tx: Tx,
    shipment: { id: string; return_id: string | null },
    status: string,
    decision: { advance: boolean; exception: string | null | undefined },
    description: string | null,
  ) {
    if (!shipment.return_id) return;
    if (status === 'FAILED_ATTEMPT') return this.pickups.onFailedAttempt(tx, shipment.id, description);
    if (decision.advance && status === 'PICKED_UP') {
      const ret = await lockReturn(tx, { id: shipment.return_id });
      await tx.updateTable('pickups').set({ status: 'PICKED_UP' }).where('shipment_id', '=', shipment.id).where('status', '=', 'SCHEDULED').execute();
      if (ret.status === 'PICKUP_SCHEDULED') await transitionReturn(tx, ret, 'PICKED_UP', COURIER_ACTOR, { note: description ?? 'Picked up by courier' });
    }
  }

  /** Scheduled fallback when webhooks are missed (FR-OT-008): poll the courier for stale shipments. */
  async pollStale() {
    if (this.courier.code === 'SIMULATOR') return 0;
    const stale = await this.db
      .selectFrom('shipments')
      .select(['awb'])
      .where('carrier', '=', this.courier.code)
      .where('status', '!=', 'DELIVERED')
      .where('awb', 'is not', null)
      .where((eb) => eb.or([eb('last_event_at', 'is', null), eb('last_event_at', '<', new Date(Date.now() - 6 * 3600 * 1000))]))
      .limit(100)
      .execute();
    for (const s of stale) {
      try {
        for (const scan of await this.courier.track(s.awb!)) {
          await this.applyCourierEvent({ provider: this.courier.code, awb: s.awb!, providerStatus: scan.providerStatus, description: scan.description, location: scan.location, eventAt: scan.eventAt.toISOString() });
        }
      } catch (err) {
        this.log.warn(`Polling ${s.awb} failed: ${(err as Error).message}`);
      }
    }
    return stale.length;
  }

  newEventId() {
    return randomUUID();
  }
}

interface RazorpayWebhook {
  event?: string;
  payload?: { refund?: { entity?: { id: string; status: string; receipt?: string | null; payment_id: string; amount: number } } };
}
