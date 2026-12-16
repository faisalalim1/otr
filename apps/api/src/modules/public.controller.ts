import { Body, Controller, HttpCode, Ip, Post } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../common/app-error.js';
import { Public } from '../common/auth.js';
import { RateLimiter } from '../common/rate-limit.js';
import { parse } from '../common/validation.js';
import { OrdersService } from './orders/orders.service.js';

const TrackBody = z.object({
  orderNo: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{3,30}$/, 'Enter the order number from your confirmation email, like ORD-10001.'),
  email: z.string().trim().toLowerCase().max(200).pipe(z.email('Enter the email address used for the order.')),
});

const MAX_FAILED_LOOKUPS = 10;
const WINDOW_SECONDS = 60;

/** Routes that need no sign-in. Each one must be safe to expose to anyone on the internet. */
@Controller('public')
export class PublicController {
  constructor(
    private readonly orders: OrdersService,
    private readonly limiter: RateLimiter,
  ) {}

  /**
   * Track an order with its number and the email it was placed with. A wrong pair is
   * always the same "not found" (no hint which half was wrong), and failed lookups are
   * rate-limited per address so order numbers can't be guessed in bulk.
   */
  @Public()
  @Post('track')
  @HttpCode(200)
  async track(@Body() raw: unknown, @Ip() ip: string) {
    const key = `track:${ip ?? 'unknown'}`;
    await this.limiter.assertAllowed(key, MAX_FAILED_LOOKUPS, 'Too many attempts. Wait a minute and try again.');
    const body = parse(TrackBody, raw);
    const found = await this.orders.publicTrack(body.orderNo, body.email);
    if (!found) {
      await this.limiter.hit(key, WINDOW_SECONDS);
      throw new AppError('NOT_FOUND', "We couldn't find an order with that number and email. Check both and try again.");
    }
    return found;
  }
}
