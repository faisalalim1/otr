import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import type { Db } from '../../common/db-helpers.js';
import { DB } from '../../common/tokens.js';
import { IdempotencyService } from '../../common/idempotency.js';
import { RateLimiter } from '../../common/rate-limit.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PickupsService } from '../pickups/pickups.service.js';
import { RefundsService } from '../refunds/refunds.service.js';
import { TrackingService } from '../tracking/tracking.service.js';
import type { Template } from '../shared/workflow.js';

/** Outbox event → job queues. One event can start several jobs. */
export const EVENT_QUEUES: Record<string, string[]> = {
  ReturnApproved: ['pickup.book'],
  PickupRescheduleRequested: ['pickup.reschedule'],
  PickupCancelRequested: ['pickup.cancel'],
  RefundRequested: ['refund.process'],
  Notify: ['notify.email'],
  WebhookReceived: ['webhook.process'],
};

export const QUEUES = [...new Set(Object.values(EVENT_QUEUES).flat()), 'refund.reconcile', 'tracking.poll', 'housekeeping'];

/**
 * All background work, as plain methods. The worker wires them to pg-boss queues; tests
 * call `drainOutbox()` to run the same handlers inline, deterministically.
 */
@Injectable()
export class JobsService {
  private readonly log = new Logger('Jobs');
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly pickups: PickupsService,
    private readonly refunds: RefundsService,
    private readonly tracking: TrackingService,
    private readonly notifications: NotificationsService,
    private readonly idempotency: IdempotencyService,
    private readonly limiter: RateLimiter,
  ) {}

  async handle(queue: string, data: Record<string, unknown>): Promise<void> {
    switch (queue) {
      case 'pickup.book':
        if (data.method === 'PICKUP') await this.pickups.book(String(data.returnId));
        return;
      case 'pickup.reschedule':
        return this.pickups.reschedule(String(data.pickupId));
      case 'pickup.cancel':
        return this.pickups.cancelWithCourier(String(data.pickupId), data.providerRef as string | undefined);
      case 'refund.process':
        return this.refunds.process(String(data.refundId));
      case 'refund.reconcile':
        await this.refunds.reconcileDue();
        return;
      case 'notify.email':
        return this.notifications.send(data as { template: Template; userId: string; data: Record<string, unknown>; dedupeKey: string });
      case 'webhook.process':
        return this.tracking.processWebhook(String(data.webhookEventId));
      case 'tracking.poll':
        await this.tracking.pollStale();
        return;
      case 'housekeeping':
        await this.idempotency.purgeExpired();
        await this.limiter.purgeExpired();
        await sql`delete from webhook_events where received_at < now() - interval '90 days' and status in ('PROCESSED','IGNORED')`.execute(this.db);
        return;
      default:
        this.log.warn(`No handler for queue ${queue}`);
    }
  }

  /**
   * Outbox relay step: claims a batch of unpublished events (SKIP LOCKED so several relays
   * can run), hands each to `publish`, and marks it published in the same transaction.
   */
  async relayBatch(publish: (queue: string, data: Record<string, unknown>, eventId: string) => Promise<void>, batch = 50): Promise<number> {
    return this.db.transaction().execute(async (tx) => {
      const events = await tx
        .selectFrom('outbox_events')
        .select(['id', 'event_type', 'payload'])
        .where('published_at', 'is', null)
        .orderBy('id')
        .limit(batch)
        .forUpdate()
        .skipLocked()
        .execute();
      for (const ev of events) {
        try {
          for (const queue of EVENT_QUEUES[ev.event_type] ?? []) await publish(queue, ev.payload as Record<string, unknown>, ev.id);
          await tx.updateTable('outbox_events').set({ published_at: new Date(), last_error: null }).where('id', '=', ev.id).execute();
        } catch (err) {
          await tx.updateTable('outbox_events').set({ attempts: sql`attempts + 1`, last_error: (err as Error).message.slice(0, 500) }).where('id', '=', ev.id).execute();
        }
      }
      return events.length;
    });
  }

  /**
   * Test/dev helper: runs every pending outbox event's handlers inline until the outbox is empty.
   * Handler errors are collected (not thrown) so one bad job can't loop forever.
   */
  async drainOutbox(maxRounds = 20): Promise<{ ran: string[]; errors: Array<{ queue: string; message: string }> }> {
    const ran: string[] = [];
    const errors: Array<{ queue: string; message: string }> = [];
    for (let i = 0; i < maxRounds; i++) {
      const n = await this.relayBatch(async (queue, data) => {
        ran.push(queue);
        try {
          await this.handle(queue, data);
        } catch (err) {
          errors.push({ queue, message: (err as Error).message });
        }
      });
      if (n === 0) break;
    }
    return { ran, errors };
  }
}
