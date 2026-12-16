import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { AppError } from '../../common/app-error.js';
import { audit, nextNumber, type Actor, type Db } from '../../common/db-helpers.js';
import { CONFIG, DB } from '../../common/tokens.js';
import type { AppConfig } from '../../config.js';
import { fromPaise, toPaise } from '../../domain/money.js';
import { OrdersService } from '../orders/orders.service.js';
import { notify, recomputeOrderStatus } from '../shared/workflow.js';

/** Checkout rules. Shipping is free from ₹999; cash on delivery is offered up to ₹10,000. */
export const SHIPPING_FEE = '49.00';
export const FREE_SHIPPING_FROM = '999.00';
export const COD_LIMIT = '10000.00';
export const MAX_QTY_PER_ITEM = 10;
const MAX_ADDRESSES = 10;

const money = z.string().trim().regex(/^\d{1,7}(\.\d{1,2})?$/, 'Enter an amount like 499 or 499.00.');
const phone = z.string().trim().regex(/^[6-9]\d{9}$/, 'Enter a 10-digit mobile number.');
const lettersOnly = (what: string) => [/^\p{L}[\p{L}\p{M} .'-]*$/u, `Use letters only in the ${what}.`] as const;
const unique = <T extends { [k: string]: unknown }>(field: keyof T) => (xs: T[]) => new Set(xs.map((x) => x[field])).size === xs.length;

export const AddressBody = z.object({
  name: z.string().trim().min(2, 'Enter the name of the person receiving the order.').max(80).regex(...lettersOnly('name')),
  line1: z.string().trim().min(3, 'Enter the house number and street.').max(120),
  line2: z.string().trim().max(120).optional(),
  city: z.string().trim().min(2, 'Enter the city.').max(60).regex(...lettersOnly('city')),
  state: z.string().trim().min(2, 'Enter the state.').max(60).regex(...lettersOnly('state')),
  pincode: z.string().trim().regex(/^[1-9]\d{5}$/, 'Enter a 6-digit PIN code.'),
  phone,
  isDefault: z.boolean().optional(),
});

export const CheckoutBody = z.object({
  items: z
    .array(z.object({ productId: z.uuid(), quantity: z.number().int().min(1).max(MAX_QTY_PER_ITEM, `You can order up to ${MAX_QTY_PER_ITEM} of one item.`) }))
    .min(1, 'Your cart is empty.')
    .max(20, 'A single order can hold up to 20 different items.')
    .refine(unique('productId'), 'Each product may appear only once.'),
  addressId: z.uuid(),
  paymentMethod: z.enum(['ONLINE', 'COD']),
});

export const ShipBody = z.object({
  /** Omit to ship everything that hasn't shipped or been cancelled. */
  items: z.array(z.object({ orderItemId: z.uuid(), quantity: z.number().int().min(1).max(999) })).min(1).refine(unique('orderItemId'), 'Each item may appear only once.').optional(),
  /** Tracking number from a real courier. Left out, the built-in courier simulator issues one. */
  awb: z.string().trim().regex(/^[A-Za-z0-9-]{6,30}$/, 'Tracking numbers are 6–30 letters, digits or dashes.').optional(),
  carrier: z.string().trim().min(2).max(40).optional(),
});

export const ProductBody = z.object({
  sku: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{3,30}$/, 'Use 3–30 capital letters, digits or dashes.'),
  name: z.string().trim().min(2, 'Enter the product name.').max(120),
  description: z.string().trim().max(500).optional(),
  categoryCode: z.string().trim().toUpperCase().regex(/^[A-Z_]{2,30}$/, 'Use capital letters, like APPAREL.'),
  // Number() is only a sign check here; a malformed amount is already refused by the pattern above.
  price: money.refine((v) => Number(v) > 0, 'The price must be more than zero.'),
  stock: z.number().int().min(0).max(100_000),
  isReturnable: z.boolean().default(true),
});
// Built from the fields directly: a default (isReturnable) must not turn an empty request into a change.
export const ProductPatch = z
  .object({
    name: ProductBody.shape.name,
    description: ProductBody.shape.description,
    categoryCode: ProductBody.shape.categoryCode,
    price: ProductBody.shape.price,
    stock: ProductBody.shape.stock,
    isReturnable: z.boolean(),
    isActive: z.boolean(),
  })
  .partial()
  .refine((p) => Object.values(p).some((v) => v !== undefined), 'Nothing to change.');

const isUniqueViolation = (err: unknown) => (err as { code?: string })?.code === '23505';

/** The storefront: catalogue, addresses, checkout and shipping an order out. */
@Injectable()
export class ShopService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly cfg: AppConfig,
    private readonly orders: OrdersService,
  ) {}

  // ───── catalogue ─────

  async products() {
    const rows = await this.db.selectFrom('products').selectAll().where('is_active', '=', true).orderBy('name').execute();
    return {
      shipping: { fee: SHIPPING_FEE, freeFrom: FREE_SHIPPING_FROM, codLimit: COD_LIMIT },
      items: rows.map((p) => ({
        id: p.id,
        sku: p.sku,
        name: p.name,
        description: p.description,
        category: p.category_code,
        price: p.price,
        isReturnable: p.is_returnable,
        // Customers see whether they can buy it, not the stock count.
        inStock: p.stock > 0,
        maxQuantity: Math.min(p.stock, MAX_QTY_PER_ITEM),
      })),
    };
  }

  async adminProducts() {
    const rows = await this.db.selectFrom('products').selectAll().orderBy('name').execute();
    return rows.map(productDto);
  }

  async createProduct(body: z.infer<typeof ProductBody>, actor: Actor) {
    try {
      return await this.db.transaction().execute(async (tx) => {
        const p = await tx
          .insertInto('products')
          .values({ sku: body.sku, name: body.name, description: body.description ?? null, category_code: body.categoryCode, price: fromPaise(toPaise(body.price)), stock: body.stock, is_returnable: body.isReturnable })
          .returningAll()
          .executeTakeFirstOrThrow();
        await audit(tx, actor, 'product.created', { type: 'product', id: p.sku }, { after: { name: p.name, price: p.price, stock: p.stock } });
        return productDto(p);
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError('VALIDATION_FAILED', 'Some fields are missing or invalid.', { fields: { sku: 'A product with this SKU already exists.' } });
      throw err;
    }
  }

  async updateProduct(id: string, body: z.infer<typeof ProductPatch>, actor: Actor) {
    return this.db.transaction().execute(async (tx) => {
      const before = await tx.selectFrom('products').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!before) throw new AppError('NOT_FOUND', 'Product not found.');
      const p = await tx
        .updateTable('products')
        .set({
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.categoryCode !== undefined ? { category_code: body.categoryCode } : {}),
          ...(body.price !== undefined ? { price: fromPaise(toPaise(body.price)) } : {}),
          ...(body.stock !== undefined ? { stock: body.stock } : {}),
          ...(body.isReturnable !== undefined ? { is_returnable: body.isReturnable } : {}),
          ...(body.isActive !== undefined ? { is_active: body.isActive } : {}),
        })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      await audit(tx, actor, 'product.updated', { type: 'product', id: p.sku }, {
        before: { name: before.name, price: before.price, stock: before.stock, active: before.is_active },
        after: { name: p.name, price: p.price, stock: p.stock, active: p.is_active },
      });
      return productDto(p);
    });
  }

  // ───── addresses ─────

  addresses(userId: string) {
    return this.db
      .selectFrom('addresses')
      .select(['id', 'name', 'line1', 'line2', 'city', 'state', 'pincode', 'phone', 'is_default as isDefault'])
      .where('user_id', '=', userId)
      .orderBy('is_default', 'desc')
      .orderBy('created_at')
      .execute();
  }

  async addAddress(userId: string, body: z.infer<typeof AddressBody>) {
    await this.db.transaction().execute(async (tx) => {
      // Lock the customer row so two requests can't both become "the first address".
      await tx.selectFrom('users').select('id').where('id', '=', userId).forUpdate().executeTakeFirstOrThrow();
      const existing = await tx.selectFrom('addresses').select('id').where('user_id', '=', userId).execute();
      if (existing.length >= MAX_ADDRESSES) throw new AppError('VALIDATION_FAILED', `You can save up to ${MAX_ADDRESSES} addresses.`);
      const makeDefault = existing.length === 0 || body.isDefault === true;
      if (makeDefault) await tx.updateTable('addresses').set({ is_default: false }).where('user_id', '=', userId).execute();
      await tx
        .insertInto('addresses')
        .values({ user_id: userId, name: body.name, line1: body.line1, line2: body.line2 || null, city: body.city, state: body.state, pincode: body.pincode, phone: body.phone, is_default: makeDefault })
        .execute();
    });
    return this.addresses(userId);
  }

  // ───── checkout ─────

  /**
   * Places an order. Stock is taken and the order written in one transaction, so two
   * customers can never both buy the last unit and a failed checkout leaves nothing behind.
   * Online orders start unpaid ("Payment pending"); cash-on-delivery orders are confirmed at once.
   */
  async checkout(customer: { id: string }, body: z.infer<typeof CheckoutBody>, actor: Actor) {
    const orderNo = await this.db.transaction().execute(async (tx) => {
      const address = await tx.selectFrom('addresses').select('id').where('id', '=', body.addressId).where('user_id', '=', customer.id).executeTakeFirst();
      if (!address) throw new AppError('VALIDATION_FAILED', 'Some fields are missing or invalid.', { fields: { addressId: 'Choose one of your saved addresses.' } });

      // Lock the products in a fixed order so two checkouts can't deadlock.
      const products = await tx.selectFrom('products').selectAll().where('id', 'in', body.items.map((i) => i.productId)).orderBy('id').forUpdate().execute();
      const lines = body.items.map((item) => {
        const p = products.find((x) => x.id === item.productId);
        if (!p || !p.is_active) throw new AppError('OUT_OF_STOCK', 'An item in your cart is no longer available. Remove it and try again.', { productId: item.productId });
        if (p.stock < item.quantity) {
          throw new AppError('OUT_OF_STOCK', p.stock === 0 ? `${p.name} is out of stock.` : `Only ${p.stock} of ${p.name} left.`, { productId: p.id, available: p.stock });
        }
        return { product: p, quantity: item.quantity, total: toPaise(p.price) * BigInt(item.quantity) };
      });
      for (const l of lines) {
        const r = await tx
          .updateTable('products')
          .set({ stock: sql`stock - ${l.quantity}` })
          .where('id', '=', l.product.id)
          .where('stock', '>=', l.quantity)
          .executeTakeFirst();
        if (Number(r.numUpdatedRows) !== 1) throw new AppError('OUT_OF_STOCK', `${l.product.name} just sold out.`, { productId: l.product.id });
      }

      const subtotal = lines.reduce((a, l) => a + l.total, 0n);
      const shipping = subtotal >= toPaise(FREE_SHIPPING_FROM) ? 0n : toPaise(SHIPPING_FEE);
      const grand = subtotal + shipping;
      if (body.paymentMethod === 'COD' && grand > toPaise(COD_LIMIT)) {
        throw new AppError('VALIDATION_FAILED', 'Some fields are missing or invalid.', { fields: { paymentMethod: `Cash on delivery is available up to ₹${Number(COD_LIMIT).toLocaleString('en-IN')}. Please pay online.` } });
      }

      const no = await nextNumber(tx, 'order_no_seq', 'ORD');
      const order = await tx
        .insertInto('orders')
        .values({
          order_no: no,
          customer_id: customer.id,
          status: 'PLACED',
          subtotal: fromPaise(subtotal),
          discount_total: '0.00',
          tax_total: '0.00',
          shipping_total: fromPaise(shipping),
          grand_total: fromPaise(grand),
          shipping_address_id: address.id,
          placed_at: new Date(),
        })
        .returning('id')
        .executeTakeFirstOrThrow();

      for (const [i, l] of lines.entries()) {
        const item = await tx
          .insertInto('order_items')
          .values({
            order_id: order.id,
            line_no: i + 1,
            sku: l.product.sku,
            product_name: l.product.name,
            category_code: l.product.category_code,
            is_returnable: l.product.is_returnable,
            unit_price: l.product.price,
            quantity: l.quantity,
            discount_amount: '0.00',
            tax_amount: '0.00',
            line_total: fromPaise(l.total),
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        await tx.insertInto('order_item_ledger').values({ order_item_id: item.id, ordered_qty: l.quantity }).execute();
      }

      const cod = body.paymentMethod === 'COD';
      await tx
        .insertInto('order_payments')
        .values({
          order_id: order.id,
          method: cod ? 'COD' : 'CARD', // the real method (UPI, card…) is recorded when the payment is verified
          provider: cod ? 'COD' : this.cfg.PAYMENT_PROVIDER === 'razorpay' ? 'RAZORPAY' : 'FAKE',
          status: 'PENDING',
          captured_amount: '0.00',
        })
        .execute();
      await tx.insertInto('order_status_history').values({ order_id: order.id, from_status: null, to_status: 'PLACED', actor_id: actor.id, note: 'Order placed' }).execute();
      await audit(tx, actor, 'order.placed', { type: 'order', id: no }, {
        after: { total: fromPaise(grand), payment: body.paymentMethod, items: lines.map((l) => ({ sku: l.product.sku, quantity: l.quantity })) },
      });
      await recomputeOrderStatus(tx, order.id, actor, cod ? 'Cash on delivery' : undefined);
      // Online orders get their confirmation email once the payment is received.
      if (cod) await notify(tx, 'order_placed', customer.id, { orderNo: no, amount: fromPaise(grand), cod: true }, `order_placed:${no}`);
      return no;
    });
    return this.orders.detail(orderNo, { customerId: customer.id });
  }

  // ───── fulfilment ─────

  /** Staff: hand items to the courier. Creates the outbound shipment the tracking screens follow. */
  async ship(orderNo: string, body: z.infer<typeof ShipBody>, actor: Actor) {
    if (!body.awb && this.cfg.COURIER_PROVIDER !== 'simulator') {
      throw new AppError('VALIDATION_FAILED', 'Some fields are missing or invalid.', { fields: { awb: 'Enter the tracking number the courier gave you.' } });
    }
    try {
      await this.db.transaction().execute(async (tx) => {
        const order = await tx.selectFrom('orders').selectAll().where('order_no', '=', orderNo).forUpdate().executeTakeFirst();
        if (!order) throw new AppError('NOT_FOUND', 'Order not found.');
        const paid = await tx
          .selectFrom('order_payments')
          .select('id')
          .where('order_id', '=', order.id)
          .where((eb) => eb.or([eb('status', '=', 'CAPTURED'), eb('method', '=', 'COD')]))
          .executeTakeFirst();
        if (!paid) throw new AppError('PAYMENT_NOT_CAPTURED', "This order hasn't been paid for, so it can't be shipped yet.");

        const lines = await tx
          .selectFrom('order_items as i')
          .innerJoin('order_item_ledger as l', 'l.order_item_id', 'i.id')
          .select(['i.id', 'i.product_name', 'l.ordered_qty', 'l.shipped_qty', 'l.cancelled_qty'])
          .where('i.order_id', '=', order.id)
          .execute();
        const wanted = body.items ?? lines.map((l) => ({ orderItemId: l.id, quantity: l.ordered_qty - l.shipped_qty - l.cancelled_qty })).filter((x) => x.quantity > 0);
        if (!wanted.length) throw new AppError('INVALID_STATE_TRANSITION', 'Nothing left to ship: every item has shipped or was cancelled.');

        for (const w of wanted) {
          const line = lines.find((l) => l.id === w.orderItemId);
          if (!line) throw new AppError('NOT_FOUND', 'Item not found on this order.', { orderItemId: w.orderItemId });
          const r = await tx
            .updateTable('order_item_ledger')
            .set({ shipped_qty: sql`shipped_qty + ${w.quantity}` })
            .where('order_item_id', '=', line.id)
            .where(sql<boolean>`ordered_qty - shipped_qty - cancelled_qty >= ${w.quantity}`)
            .executeTakeFirst();
          if (Number(r.numUpdatedRows) !== 1) {
            throw new AppError('INVALID_STATE_TRANSITION', `Only ${line.ordered_qty - line.shipped_qty - line.cancelled_qty} of ${line.product_name} left to ship.`, { orderItemId: line.id });
          }
        }

        const previous = await tx.selectFrom('shipments').select('id').where('order_id', '=', order.id).where('direction', '=', 'OUTBOUND').execute();
        const awb = body.awb?.toUpperCase() ?? `SIMO${orderNo.replace(/\D/g, '')}${String.fromCharCode(65 + (previous.length % 26))}${previous.length >= 26 ? previous.length : ''}`;
        const carrier = body.awb ? (body.carrier ?? (this.cfg.COURIER_PROVIDER === 'shiprocket' ? 'SHIPROCKET' : 'OTHER')) : 'SIMULATOR';
        const now = new Date();
        const shipment = await tx
          .insertInto('shipments')
          .values({ order_id: order.id, direction: 'OUTBOUND', carrier, awb, status: 'CREATED', status_rank: 10, eta: new Date(now.getTime() + 4 * 24 * 3600 * 1000), last_event_at: now })
          .returning('id')
          .executeTakeFirstOrThrow();
        await tx.insertInto('shipment_items').values(wanted.map((w) => ({ shipment_id: shipment.id, order_item_id: w.orderItemId, quantity: w.quantity }))).execute();
        await tx
          .insertInto('tracking_events')
          .values({ shipment_id: shipment.id, dedupe_key: `created:${awb}`, provider_status: 'CREATED', status: 'CREATED', description: 'Shipment created', location: this.cfg.WAREHOUSE_CITY, event_at: now })
          .execute();
        await audit(tx, actor, 'order.shipped', { type: 'order', id: orderNo }, { after: { awb, carrier, items: wanted } });
        await recomputeOrderStatus(tx, order.id, actor, `Shipment ${awb} created`);
        await notify(tx, 'order_shipped', order.customer_id, { orderNo, awb }, `order_shipped:${shipment.id}`);
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError('VALIDATION_FAILED', 'Some fields are missing or invalid.', { fields: { awb: 'This tracking number is already used by another shipment.' } });
      throw err;
    }
    return this.orders.detail(orderNo, { staff: true });
  }
}

function productDto(p: { id: string; sku: string; name: string; description: string | null; category_code: string; price: string; stock: number; is_returnable: boolean; is_active: boolean }) {
  return { id: p.id, sku: p.sku, name: p.name, description: p.description, category: p.category_code, price: p.price, stock: p.stock, isReturnable: p.is_returnable, isActive: p.is_active };
}
