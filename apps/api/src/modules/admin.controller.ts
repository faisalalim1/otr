import { Body, Controller, ForbiddenException, Get, Headers, Inject, Param, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { AppError } from '../common/app-error.js';
import { CorrelationId, CurrentUser, Requires, type AuthUser } from '../common/auth.js';
import { audit, etag, parseIfMatch, verifyAuditChain, type Actor, type Db } from '../common/db-helpers.js';
import { IdempotencyService } from '../common/idempotency.js';
import { CONFIG, DB } from '../common/tokens.js';
import { parse } from '../common/validation.js';
import type { AppConfig } from '../config.js';
import { FAKE_MODES } from '../integrations/payments/fake.gateway.js';
import { OrdersService } from './orders/orders.service.js';
import { ReturnsService, DecisionBody, RejectBody } from './returns/returns.service.js';
import { WarehouseService, ReceiptBody, InspectionBody } from './warehouse/warehouse.service.js';
import { RefundsService } from './refunds/refunds.service.js';
import { PickupsService } from './pickups/pickups.service.js';
import { TrackingService } from './tracking/tracking.service.js';
import { NotificationsService } from './notifications/notifications.service.js';

const Paging = z.object({ limit: z.coerce.number().int().min(1).max(100).default(25), cursor: z.string().optional() });
const ReturnQuery = Paging.extend({ status: z.string().optional(), q: z.string().max(100).optional() });
const OrderQuery = Paging.extend({ status: z.string().optional(), q: z.string().max(100).optional() });
const RefundQuery = Paging.extend({ status: z.string().optional() });
const ManualRefundBody = z.object({ reference: z.string().trim().min(4, 'Enter the bank transfer reference (UTR).').max(64).regex(/^[\w-]+$/, 'Letters, digits and - only.') });
const CourierEventBody = z.object({
  awb: z.string().trim().min(1),
  status: z.enum(['CREATED', 'PICKED_UP', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'DELAYED', 'FAILED_ATTEMPT', 'RTO', 'LOST']),
  description: z.string().trim().max(200).optional(),
  location: z.string().trim().max(100).optional(),
  eventAt: z.iso.datetime({ offset: true }).optional(),
  /** Send the same ID twice to test duplicate handling. */
  eventId: z.string().trim().max(100).optional(),
});
const PaymentModeBody = z.object({ mode: z.enum(FAKE_MODES) });
const AuditQuery = z.object({ entityType: z.string().optional(), entityId: z.string().optional(), limit: z.coerce.number().int().min(1).max(200).default(100) });

function staffActor(user: AuthUser, correlationId: string): Actor {
  return { id: user.id, role: user.role, type: 'STAFF', correlationId };
}

/** Staff routes. Every action is permission-checked (@Requires) and audited (review doc §9). */
@Controller('admin')
export class AdminController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly cfg: AppConfig,
    private readonly orders: OrdersService,
    private readonly returns: ReturnsService,
    private readonly warehouse: WarehouseService,
    private readonly refunds: RefundsService,
    private readonly pickups: PickupsService,
    private readonly tracking: TrackingService,
    private readonly notifications: NotificationsService,
    private readonly idem: IdempotencyService,
  ) {}

  // ───── Orders ─────
  @Get('orders')
  @Requires('orders.read.any')
  listOrders(@Query() query: unknown) {
    const q = parse(OrderQuery, query);
    return this.orders.list({ q: q.q, status: q.status, limit: q.limit, cursor: q.cursor });
  }

  @Get('orders/:orderNo')
  @Requires('orders.read.any')
  order(@Param('orderNo') orderNo: string) {
    return this.orders.detail(orderNo, { staff: true });
  }

  // ───── Returns ─────
  @Get('returns')
  @Requires('returns.read.any')
  listReturns(@Query() query: unknown) {
    const q = parse(ReturnQuery, query);
    return this.returns.list({ status: q.status ? q.status.split(',') : undefined, q: q.q, limit: q.limit, cursor: q.cursor });
  }

  @Get('returns/:returnNo')
  @Requires('returns.read.any')
  async getReturn(@Param('returnNo') returnNo: string, @Res({ passthrough: true }) res: Response) {
    const r = await this.returns.detail(returnNo, { staff: true });
    res.setHeader('ETag', etag(r.version));
    return r;
  }

  @Post('returns/:returnNo/approve')
  @Requires('returns.review')
  approve(@CurrentUser() u: AuthUser, @Param('returnNo') returnNo: string, @Body() raw: unknown, @Headers('if-match') ifMatch: string | undefined, @CorrelationId() cid: string) {
    return this.returns.approve(returnNo, parseIfMatch(ifMatch, true)!, parse(DecisionBody, raw ?? {}), staffActor(u, cid));
  }

  @Post('returns/:returnNo/reject')
  @Requires('returns.review')
  reject(@CurrentUser() u: AuthUser, @Param('returnNo') returnNo: string, @Body() raw: unknown, @Headers('if-match') ifMatch: string | undefined, @CorrelationId() cid: string) {
    return this.returns.reject(returnNo, parseIfMatch(ifMatch, true)!, parse(RejectBody, raw), staffActor(u, cid));
  }

  @Post('returns/:returnNo/receipt')
  @Requires('returns.receive')
  receive(@CurrentUser() u: AuthUser, @Param('returnNo') returnNo: string, @Body() raw: unknown, @Headers('idempotency-key') key: string | undefined, @CorrelationId() cid: string) {
    const body = parse(ReceiptBody, raw);
    return this.idem.run({ userId: u.id, route: `receipt:${returnNo}`, key, body }, () => this.warehouse.receive(returnNo, body, staffActor(u, cid)));
  }

  @Post('returns/:returnNo/inspection')
  @Requires('returns.inspect')
  inspect(@CurrentUser() u: AuthUser, @Param('returnNo') returnNo: string, @Body() raw: unknown, @Headers('idempotency-key') key: string | undefined, @CorrelationId() cid: string) {
    const body = parse(InspectionBody, raw);
    return this.idem.run({ userId: u.id, route: `inspection:${returnNo}`, key, body }, () => this.warehouse.inspect(returnNo, body, staffActor(u, cid)));
  }

  @Post('returns/:returnNo/pickup/retry')
  @Requires('pickups.manage')
  retryPickup(@CurrentUser() u: AuthUser, @Param('returnNo') returnNo: string, @CorrelationId() cid: string) {
    return this.pickups.retryBooking(returnNo, staffActor(u, cid));
  }

  // ───── Refunds ─────
  @Get('refunds')
  @Requires('refunds.read')
  listRefunds(@Query() query: unknown) {
    const q = parse(RefundQuery, query);
    return this.refunds.list({ status: q.status, limit: q.limit, cursor: q.cursor });
  }

  @Get('refunds/:refundNo')
  @Requires('refunds.read')
  refund(@Param('refundNo') refundNo: string) {
    return this.refunds.getByNo(refundNo);
  }

  @Post('refunds/:refundNo/check')
  @Requires('refunds.manage')
  async check(@CurrentUser() u: AuthUser, @Param('refundNo') refundNo: string, @CorrelationId() cid: string) {
    const r = await this.db.selectFrom('refunds').select('id').where('refund_no', '=', refundNo).executeTakeFirst();
    if (!r) throw new AppError('NOT_FOUND', 'Refund not found.');
    await this.refunds.process(r.id); // sends anything still PENDING
    return this.refunds.reconcile(r.id, staffActor(u, cid));
  }

  @Post('refunds/:refundNo/retry')
  @Requires('refunds.manage')
  retry(@CurrentUser() u: AuthUser, @Param('refundNo') refundNo: string, @Headers('idempotency-key') key: string | undefined, @CorrelationId() cid: string) {
    return this.idem.run({ userId: u.id, route: `refund-retry:${refundNo}`, key, body: {} }, () => this.refunds.retry(refundNo, staffActor(u, cid)));
  }

  @Post('refunds/:refundNo/manual-complete')
  @Requires('refunds.manage')
  manual(@CurrentUser() u: AuthUser, @Param('refundNo') refundNo: string, @Body() raw: unknown, @Headers('idempotency-key') key: string | undefined, @CorrelationId() cid: string) {
    const body = parse(ManualRefundBody, raw);
    return this.idem.run({ userId: u.id, route: `refund-manual:${refundNo}`, key, body }, () => this.refunds.completeManually(refundNo, body.reference, staffActor(u, cid)));
  }

  // ───── Audit & notifications ─────
  @Get('audit')
  @Requires('audit.read')
  auditLog(@Query() query: unknown) {
    const q = parse(AuditQuery, query);
    let sel = this.db
      .selectFrom('audit_logs as a')
      .leftJoin('users as u', 'u.id', 'a.actor_id')
      .select(['a.id', 'a.action', 'a.entity_type', 'a.entity_id', 'a.actor_role', 'u.name as actor_name', 'a.before', 'a.after', 'a.reason', 'a.occurred_at', 'a.correlation_id'])
      .orderBy('a.id', 'desc')
      .limit(q.limit);
    if (q.entityType) sel = sel.where('a.entity_type', '=', q.entityType);
    if (q.entityId) sel = sel.where('a.entity_id', '=', q.entityId);
    return sel.execute();
  }

  @Get('audit/verify')
  @Requires('audit.read')
  async verifyAudit() {
    const brokenAt = await verifyAuditChain(this.db);
    return { intact: brokenAt === null, brokenAtId: brokenAt };
  }

  @Get('notifications')
  @Requires('returns.read.any')
  sentNotifications() {
    return this.notifications.list(undefined, 100);
  }

  // ───── Simulators (dev/test only) ─────
  @Post('simulator/courier-events')
  @Requires('simulator.use')
  async courierEvent(@CurrentUser() u: AuthUser, @Body() raw: unknown, @CorrelationId() cid: string) {
    this.devOnly();
    const body = parse(CourierEventBody, raw);
    const shipment = await this.db.selectFrom('shipments').select(['carrier']).where('awb', '=', body.awb).executeTakeFirst();
    if (!shipment) throw new AppError('NOT_FOUND', 'No shipment with that tracking number.');
    if (shipment.carrier !== 'SIMULATOR') throw new AppError('VALIDATION_FAILED', 'Only simulator shipments can be driven from here.');
    const payload = {
      provider: 'SIMULATOR' as const,
      awb: body.awb,
      providerStatus: body.status,
      description: body.description ?? null,
      location: body.location ?? null,
      eventAt: body.eventAt ?? new Date().toISOString(),
      providerEventId: body.eventId ?? null,
    };
    const stored = await this.tracking.receive('SIMULATOR', body.eventId ?? this.tracking.newEventId(), body.status, payload);
    await this.db.transaction().execute((tx) => audit(tx, staffActor(u, cid), 'simulator.courier_event', { type: 'shipment', id: body.awb }, { after: payload }));
    return { accepted: true, duplicate: !stored };
  }

  @Get('simulator/payment-mode')
  @Requires('simulator.use')
  async paymentMode() {
    const row = await this.db.selectFrom('app_settings').select('value').where('key', '=', 'fake_payment_mode').executeTakeFirst();
    return { mode: row?.value ?? 'SUCCESS', modes: FAKE_MODES, provider: this.cfg.PAYMENT_PROVIDER };
  }

  @Put('simulator/payment-mode')
  @Requires('simulator.use')
  async setPaymentMode(@CurrentUser() u: AuthUser, @Body() raw: unknown, @CorrelationId() cid: string) {
    this.devOnly();
    const { mode } = parse(PaymentModeBody, raw);
    await this.db.transaction().execute(async (tx) => {
      await tx.insertInto('app_settings').values({ key: 'fake_payment_mode', value: mode }).onConflict((oc) => oc.column('key').doUpdateSet({ value: mode, updated_at: new Date() })).execute();
      await audit(tx, staffActor(u, cid), 'simulator.payment_mode', { type: 'setting', id: 'fake_payment_mode' }, { after: { mode } });
    });
    return { mode };
  }

  private devOnly() {
    if (this.cfg.NODE_ENV === 'production') throw new ForbiddenException('Simulators are disabled in production.');
  }
}
