import { Body, Controller, Get, Headers, Param, Post, Put } from '@nestjs/common';
import { AppError } from '../../common/app-error.js';
import { CorrelationId, CurrentUser, Requires, type AuthUser } from '../../common/auth.js';
import type { Actor } from '../../common/db-helpers.js';
import { IdempotencyService } from '../../common/idempotency.js';
import { parse } from '../../common/validation.js';
import { AddressBody, CheckoutBody, ProductBody, ProductPatch, ShipBody, ShopService } from './shop.service.js';

const actorOf = (user: AuthUser, type: Actor['type'], correlationId: string): Actor => ({ id: user.id, role: user.role, type, correlationId });

/** Customer side of the storefront: browse, save an address, place an order. */
@Controller('me')
@Requires('me')
export class ShopController {
  constructor(
    private readonly shop: ShopService,
    private readonly idem: IdempotencyService,
  ) {}

  @Get('products')
  products() {
    return this.shop.products();
  }

  @Post('addresses')
  addAddress(@CurrentUser() user: AuthUser, @Body() raw: unknown, @Headers('idempotency-key') key: string | undefined) {
    const body = parse(AddressBody, raw);
    return this.idem.run({ userId: user.id, route: 'add-address', key, body }, () => this.shop.addAddress(user.id, body));
  }

  /** Checkout. The Idempotency-Key makes a double click or a retried request place one order. */
  @Post('orders')
  checkout(@CurrentUser() user: AuthUser, @Body() raw: unknown, @Headers('idempotency-key') key: string | undefined, @CorrelationId() cid: string) {
    const body = parse(CheckoutBody, raw);
    return this.idem.run({ userId: user.id, route: 'checkout', key, body }, () => this.shop.checkout(user, body, actorOf(user, 'CUSTOMER', cid)));
  }
}

/** Staff side: ship orders and manage the catalogue. */
@Controller('admin')
export class ShopAdminController {
  constructor(
    private readonly shop: ShopService,
    private readonly idem: IdempotencyService,
  ) {}

  @Post('orders/:orderNo/shipments')
  @Requires('pickups.manage')
  ship(@CurrentUser() u: AuthUser, @Param('orderNo') orderNo: string, @Body() raw: unknown, @Headers('idempotency-key') key: string | undefined, @CorrelationId() cid: string) {
    const body = parse(ShipBody, raw ?? {});
    return this.idem.run({ userId: u.id, route: `ship:${orderNo}`, key, body }, () => this.shop.ship(orderNo, body, actorOf(u, 'STAFF', cid)));
  }

  @Get('products')
  @Requires('orders.read.any')
  products() {
    return this.shop.adminProducts();
  }

  @Post('products')
  @Requires('catalog.manage')
  createProduct(@CurrentUser() u: AuthUser, @Body() raw: unknown, @CorrelationId() cid: string) {
    return this.shop.createProduct(parse(ProductBody, raw), actorOf(u, 'STAFF', cid));
  }

  @Put('products/:id')
  @Requires('catalog.manage')
  updateProduct(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() raw: unknown, @CorrelationId() cid: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AppError('NOT_FOUND', 'Product not found.');
    return this.shop.updateProduct(id, parse(ProductPatch, raw), actorOf(u, 'STAFF', cid));
  }
}
