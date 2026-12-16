import { createHmac, timingSafeEqual } from 'node:crypto';
import { Body, Controller, Get, Headers, HttpCode, Inject, Logger, Param, Post, Req } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { AppError } from '../common/app-error.js';
import { CurrentUser, Public, type AuthUser } from '../common/auth.js';
import { CONFIG } from '../common/tokens.js';
import type { AppConfig } from '../config.js';
import { verifyRazorpayWebhook } from '../integrations/payments/razorpay.gateway.js';
import { TrackingService } from './tracking/tracking.service.js';
import { UploadsService } from './uploads/uploads.service.js';

const MAX_SKEW_MS = 5 * 60 * 1000;

/**
 * Provider webhooks (review doc §8): verify → store raw (deduped) → 200 fast → process in the worker.
 * A bad signature is 401 and nothing is stored.
 */
@Controller('webhooks')
export class WebhooksController {
  private readonly log = new Logger('Webhooks');
  constructor(
    @Inject(CONFIG) private readonly cfg: AppConfig,
    private readonly tracking: TrackingService,
  ) {}

  @Public()
  @Post('razorpay')
  @HttpCode(200)
  async razorpay(@Req() req: RawBodyRequest<Request>, @Headers('x-razorpay-signature') sig: string | undefined, @Headers('x-razorpay-event-id') eventId: string | undefined) {
    const secret = this.cfg.RAZORPAY_WEBHOOK_SECRET;
    if (!secret || !req.rawBody || !verifyRazorpayWebhook(req.rawBody, sig, secret)) {
      this.log.warn('Rejected Razorpay webhook: bad signature');
      throw new AppError('UNAUTHENTICATED', 'Invalid signature.');
    }
    const body = req.body as { event?: string; payload?: { refund?: { entity?: { id?: string } } } };
    const id = eventId ?? `${body.event}:${body.payload?.refund?.entity?.id ?? 'unknown'}`;
    const stored = await this.tracking.receive('RAZORPAY', id, body.event ?? null, body);
    return { received: true, duplicate: !stored };
  }

  /** Signed simulator webhook (lets tests exercise the real webhook path). */
  @Public()
  @Post('courier/simulator')
  @HttpCode(200)
  async simulator(@Req() req: RawBodyRequest<Request>, @Headers('x-signature') sig: string | undefined, @Headers('x-timestamp') ts: string | undefined) {
    const t = Number(ts);
    if (!sig || !Number.isFinite(t) || Math.abs(Date.now() - t) > MAX_SKEW_MS) throw new AppError('UNAUTHENTICATED', 'Missing or stale signature.');
    const expected = createHmac('sha256', this.cfg.SIMULATOR_WEBHOOK_SECRET).update(`${ts}.${req.rawBody?.toString() ?? ''}`).digest('hex');
    if (expected.length !== sig.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(sig))) throw new AppError('UNAUTHENTICATED', 'Invalid signature.');
    const b = req.body as { awb: string; status: string; description?: string; location?: string; eventAt?: string; eventId?: string };
    if (!b?.awb || !b?.status) throw new AppError('VALIDATION_FAILED', 'awb and status are required.');
    const id = b.eventId ?? this.tracking.newEventId();
    const stored = await this.tracking.receive('SIMULATOR', id, b.status, {
      provider: 'SIMULATOR',
      awb: b.awb,
      providerStatus: b.status,
      description: b.description ?? null,
      location: b.location ?? null,
      eventAt: b.eventAt ?? new Date().toISOString(),
      providerEventId: b.eventId ?? null,
    });
    return { received: true, duplicate: !stored };
  }

  /** Shiprocket tracking webhook; authenticated with the token configured in the Shiprocket panel. */
  @Public()
  @Post('courier/shiprocket')
  @HttpCode(200)
  async shiprocket(@Headers('x-api-key') token: string | undefined, @Body() body: ShiprocketHook) {
    const expected = this.cfg.SHIPROCKET_WEBHOOK_TOKEN;
    if (!expected || !token || token.length !== expected.length || !timingSafeEqual(Buffer.from(token), Buffer.from(expected))) {
      throw new AppError('UNAUTHENTICATED', 'Invalid token.');
    }
    if (!body?.awb || !body.current_status) return { received: true, ignored: true };
    const eventAt = body.current_timestamp ? new Date(`${body.current_timestamp.replace(' ', 'T')}+05:30`).toISOString() : new Date().toISOString();
    const id = `${body.awb}:${body.current_status_id ?? body.current_status}:${eventAt}`;
    const stored = await this.tracking.receive('SHIPROCKET', id, body.current_status, {
      provider: 'SHIPROCKET',
      awb: String(body.awb),
      providerStatus: body.current_status,
      description: body.scans?.at(-1)?.activity ?? null,
      location: body.scans?.at(-1)?.location ?? null,
      eventAt,
      providerEventId: id,
    });
    return { received: true, duplicate: !stored };
  }
}

interface ShiprocketHook {
  awb?: string | number;
  current_status?: string;
  current_status_id?: number;
  current_timestamp?: string;
  scans?: Array<{ activity?: string; location?: string }>;
}

/** Evidence photos: owner or staff only. */
@Controller('files')
export class FilesController {
  constructor(private readonly uploads: UploadsService) {}

  @Get(':id')
  file(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AppError('NOT_FOUND', 'File not found.');
    return this.uploads.open(user, id);
  }
}
