import { Body, Controller, Get, Headers, Inject, Param, Post, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { z } from 'zod';
import { CorrelationId, CurrentUser, Requires, type AuthUser } from '../common/auth.js';
import { etag, parseIfMatch, type Actor, type Db } from '../common/db-helpers.js';
import { IdempotencyService } from '../common/idempotency.js';
import { DB } from '../common/tokens.js';
import { parse } from '../common/validation.js';
import { OrdersService, CancelOrderBody } from './orders/orders.service.js';
import { ReturnsService, CreateReturnBody, CancelReturnBody } from './returns/returns.service.js';
import { PaymentsService, VerifyPaymentBody } from './payments/payments.service.js';
import { UploadsService } from './uploads/uploads.service.js';

const Paging = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20), cursor: z.string().optional() });

function customerActor(user: AuthUser, correlationId: string): Actor {
  return { id: user.id, role: user.role, type: 'CUSTOMER', correlationId };
}

/** Customer routes: everything is scoped to the signed-in customer (review doc §6). */
@Controller('me')
@Requires('me')
export class CustomerController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly orders: OrdersService,
    private readonly returns: ReturnsService,
    private readonly payments: PaymentsService,
    private readonly uploads: UploadsService,
    private readonly idem: IdempotencyService,
  ) {}

  @Get('orders')
  listOrders(@CurrentUser() user: AuthUser, @Query() query: unknown) {
    const p = parse(Paging, query);
    return this.orders.list({ customerId: user.id, limit: p.limit, cursor: p.cursor });
  }

  @Get('orders/:orderNo')
  async order(@CurrentUser() user: AuthUser, @Param('orderNo') orderNo: string, @Res({ passthrough: true }) res: Response) {
    const o = await this.orders.detail(orderNo, { customerId: user.id });
    res.setHeader('ETag', etag(o.version));
    return o;
  }

  @Post('orders/:orderNo/cancel')
  cancelOrder(
    @CurrentUser() user: AuthUser,
    @Param('orderNo') orderNo: string,
    @Body() raw: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @CorrelationId() cid: string,
  ) {
    const body = parse(CancelOrderBody, raw);
    return this.idem.run({ userId: user.id, route: `cancel-order:${orderNo}`, key, body }, () =>
      this.orders.cancel(user.id, orderNo, body, customerActor(user, cid)),
    );
  }

  @Get('orders/:orderNo/return-eligibility')
  eligibility(@CurrentUser() user: AuthUser, @Param('orderNo') orderNo: string) {
    return this.returns.eligibility(user.id, orderNo);
  }

  @Post('orders/:orderNo/pay')
  pay(@CurrentUser() user: AuthUser, @Param('orderNo') orderNo: string, @CorrelationId() cid: string) {
    return this.payments.start(user, orderNo, customerActor(user, cid));
  }

  @Post('orders/:orderNo/pay/verify')
  verifyPay(@CurrentUser() user: AuthUser, @Param('orderNo') orderNo: string, @Body() raw: unknown, @CorrelationId() cid: string) {
    return this.payments.verify(user.id, orderNo, parse(VerifyPaymentBody, raw), customerActor(user, cid));
  }

  @Get('return-reasons')
  reasons() {
    return this.returns.reasons();
  }

  @Post('uploads')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024, files: 1 } }))
  upload(@CurrentUser() user: AuthUser, @UploadedFile() file: Express.Multer.File | undefined) {
    return this.uploads.save(user.id, file);
  }

  @Get('returns')
  listReturns(@CurrentUser() user: AuthUser, @Query() query: unknown) {
    const p = parse(Paging, query);
    return this.returns.list({ customerId: user.id, limit: p.limit, cursor: p.cursor });
  }

  @Post('returns')
  createReturn(@CurrentUser() user: AuthUser, @Body() raw: unknown, @Headers('idempotency-key') key: string | undefined, @CorrelationId() cid: string) {
    const body = parse(CreateReturnBody, raw);
    return this.idem.run({ userId: user.id, route: 'create-return', key, body }, () => this.returns.create(user, body, customerActor(user, cid)));
  }

  @Get('returns/:returnNo')
  async getReturn(@CurrentUser() user: AuthUser, @Param('returnNo') returnNo: string, @Res({ passthrough: true }) res: Response) {
    const r = await this.returns.detail(returnNo, { customerId: user.id });
    res.setHeader('ETag', etag(r.version));
    return r;
  }

  @Post('returns/:returnNo/cancel')
  cancelReturn(
    @CurrentUser() user: AuthUser,
    @Param('returnNo') returnNo: string,
    @Body() raw: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @Headers('idempotency-key') key: string | undefined,
    @CorrelationId() cid: string,
  ) {
    const body = parse(CancelReturnBody, raw ?? {});
    const version = parseIfMatch(ifMatch, false);
    return this.idem.run({ userId: user.id, route: `cancel-return:${returnNo}`, key, body }, () =>
      this.returns.cancelByCustomer(user.id, returnNo, version, body.reason, customerActor(user, cid)),
    );
  }

  @Get('addresses')
  addresses(@CurrentUser() user: AuthUser) {
    return this.db.selectFrom('addresses').select(['id', 'name', 'line1', 'line2', 'city', 'state', 'pincode', 'phone', 'is_default as isDefault']).where('user_id', '=', user.id).execute();
  }
}
