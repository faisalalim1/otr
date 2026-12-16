import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { bootApp, key, type TestKit } from './helpers.js';

/**
 * The storefront, exercised with data created through the API only: a brand-new customer
 * signs up, saves an address, buys from the catalogue, pays, and the order is shipped,
 * delivered, returned and refunded. Nothing here depends on the fixture orders.
 */
let t: TestKit;
beforeAll(async () => {
  t = await bootApp();
});
afterAll(() => t.close());
beforeEach(() => t.reset());

const ADDRESS = { name: 'Meera Nair', line1: '12 Lake View Road', city: 'Bengaluru', state: 'Karnataka', pincode: '560038', phone: '9812345678' };

class Shopper {
  constructor(readonly token: string, readonly id: string) {}
  get(path: string) {
    return t.http.get(`/api/v1${path}`).set('Authorization', `Bearer ${this.token}`);
  }
  post(path: string, body: unknown = {}, idem: string | null = key()) {
    const req = t.http.post(`/api/v1${path}`).set('Authorization', `Bearer ${this.token}`);
    if (idem) req.set('Idempotency-Key', idem);
    return req.send(body as object);
  }
  async addAddress(over: Record<string, unknown> = {}) {
    const r = await this.post('/me/addresses', { ...ADDRESS, ...over });
    expect(r.status).toBe(201);
    return (r.body as Array<{ id: string; line1: string }>).find((a) => a.line1 === (over.line1 ?? ADDRESS.line1))!.id;
  }
}

let n = 0;
async function signUp(over: Record<string, unknown> = {}) {
  const r = await t.http.post('/api/v1/auth/register').send({ name: 'Meera Nair', email: `meera${++n}-${Date.now()}@example.com`, password: 'Sunrise2026', ...over });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return new Shopper(r.body.token, r.body.user.id);
}
async function productId(sku: string) {
  return (await t.db.selectFrom('products').select('id').where('sku', '=', sku).executeTakeFirstOrThrow()).id;
}
async function stock(sku: string) {
  return (await t.db.selectFrom('products').select('stock').where('sku', '=', sku).executeTakeFirstOrThrow()).stock;
}
async function cart(lines: Array<[string, number]>) {
  return Promise.all(lines.map(async ([sku, quantity]) => ({ productId: await productId(sku), quantity })));
}
async function placeOrder(s: Shopper, lines: Array<[string, number]>, paymentMethod: 'ONLINE' | 'COD', addressId?: string) {
  const r = await s.post('/me/orders', { items: await cart(lines), addressId: addressId ?? (await s.addAddress()), paymentMethod });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as { orderNo: string; status: string; totals: Record<string, string>; payment: { pendingPayment: boolean; amountDue: string }; items: Array<{ id: string; name: string }>; shipments: Array<{ awb: string }> };
}
const ship = (orderNo: string, body: unknown = {}, user: Parameters<TestKit['post']>[0] = 'logistics') => t.post(user, `/admin/orders/${orderNo}/shipments`, body, { 'Idempotency-Key': key() });
const emails = async (template: string) => (await t.db.selectFrom('notifications').select('to_address').where('template', '=', template).execute()).length;

describe('sign-up', () => {
  it('creates a customer account that can sign in and starts with no orders', async () => {
    const r = await t.http.post('/api/v1/auth/register').send({ name: '  Meera Nair ', email: ' Meera@Example.com ', password: 'Sunrise2026', phone: '9812345678' });
    expect(r.status).toBe(201);
    expect(r.body.user).toMatchObject({ name: 'Meera Nair', email: 'meera@example.com', role: 'CUSTOMER', permissions: ['me'] });
    const s = new Shopper(r.body.token, r.body.user.id);
    expect((await s.get('/me/orders')).body.items).toEqual([]);
    expect((await s.get('/admin/returns')).status).toBe(403);
    expect((await t.http.post('/api/v1/auth/login').send({ email: 'meera@example.com', password: 'Sunrise2026' })).status).toBe(200);
    const row = await t.db.selectFrom('users').select('password_hash').where('email', '=', 'meera@example.com').executeTakeFirstOrThrow();
    expect(row.password_hash).not.toContain('Sunrise2026');
  });

  it('refuses a duplicate email, weak passwords and bad input, and never grants a staff role', async () => {
    const reg = (b: unknown) => t.http.post('/api/v1/auth/register').send(b as object);
    const base = { name: 'Dev Shah', email: 'dev@example.com', password: 'Sunrise2026' };
    const dup = await reg({ ...base, email: 'ASHA@example.com' });
    expect(dup.status).toBe(400);
    expect(dup.body.error.details.fields.email).toContain('already exists');
    for (const bad of [{ password: 'short1' }, { password: 'allletters' }, { password: '12345678' }, { email: 'nope' }, { name: 'x' }, { name: 'R2D2 9000' }, { name: '<b>Dev</b>' }, { phone: '12345' }, { phone: '98abc45678' }, { phone: '1234567890' }, { name: undefined }]) {
      expect((await reg({ ...base, ...bad })).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await reg('junk')).status).toBe(400);
    const sneaky = await reg({ ...base, role: 'ADMIN', permissions: ['audit.read'] });
    expect(sneaky.status).toBe(201);
    expect(sneaky.body.user.role).toBe('CUSTOMER');
    expect((await t.http.get('/api/v1/admin/audit').set('Authorization', `Bearer ${sneaky.body.token}`)).status).toBe(403);
  });

  it('accepts names written in Indian scripts', async () => {
    const r = await t.http.post('/api/v1/auth/register').send({ name: 'मीरा नायर', email: 'meera.hindi@example.com', password: 'Sunrise2026' });
    expect(r.status).toBe(201);
    expect(r.body.user.name).toBe('मीरा नायर');
  });

  it('limits how many accounts one address can create', async () => {
    let last = 0;
    for (let i = 0; i < 21; i++) last = (await t.http.post('/api/v1/auth/register').send({ name: 'Bulk User', email: `bulk${i}@example.com`, password: 'Sunrise2026' })).status;
    expect(last).toBe(429);
    expect(await t.db.selectFrom('users').select('id').where('email', 'like', 'bulk%').execute()).toHaveLength(20);
  });
});

describe('addresses', () => {
  it('saves addresses, keeps exactly one default, and keeps them private', async () => {
    const s = await signUp();
    const first = await s.post('/me/addresses', ADDRESS);
    expect(first.status).toBe(201);
    expect(first.body).toHaveLength(1);
    expect(first.body[0].isDefault).toBe(true);
    const second = await s.post('/me/addresses', { ...ADDRESS, line1: '7 Hill Street', isDefault: true });
    expect(second.body).toHaveLength(2);
    expect(second.body.filter((a: { isDefault: boolean }) => a.isDefault)).toHaveLength(1);
    expect(second.body[0].line1).toBe('7 Hill Street');
    const other = await signUp();
    expect((await other.get('/me/addresses')).body).toEqual([]);
  });

  it('validates the address', async () => {
    const s = await signUp();
    for (const bad of [{ pincode: '012345' }, { pincode: '5600' }, { pincode: '56003A' }, { phone: '123' }, { phone: 'ninenine12' }, { line1: '' }, { city: '' }, { city: 'City 17' }, { state: '12' }, { name: '' }, { name: 'M33ra' }]) {
      const r = await s.post('/me/addresses', { ...ADDRESS, ...bad });
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(Object.keys(r.body.error.details.fields)).toEqual([Object.keys(bad)[0]]);
    }
    expect((await s.post('/me/addresses', ADDRESS, null)).status).toBe(400); // no Idempotency-Key
    expect((await s.get('/me/addresses')).body).toEqual([]);
  });
});

describe('catalogue', () => {
  it('shows customers what they can buy without revealing stock counts', async () => {
    const s = await signUp();
    const r = await s.get('/me/products');
    expect(r.status).toBe(200);
    expect(r.body.shipping).toEqual({ fee: '49.00', freeFrom: '999.00', codLimit: '10000.00' });
    const earbuds = r.body.items.find((p: { sku: string }) => p.sku === 'EARBUDS-LTD');
    expect(earbuds).toMatchObject({ price: '1.00', inStock: true, maxQuantity: 2 });
    expect(earbuds.stock).toBeUndefined();
    expect((await t.get('support', '/me/products')).status).toBe(403);
    expect((await t.http.get('/api/v1/me/products')).status).toBe(401);
  });

  it('lets an admin add and change products; everyone else is refused', async () => {
    const body = { sku: 'lamp-desk', name: 'LED Desk Lamp', categoryCode: 'home', price: '1299', stock: 5 };
    expect((await t.post('support', '/admin/products', body)).status).toBe(403);
    expect((await t.post('asha', '/admin/products', body)).status).toBe(403);
    const made = await t.post('admin', '/admin/products', body);
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ sku: 'LAMP-DESK', category: 'HOME', price: '1299.00', stock: 5, isActive: true, isReturnable: true });

    const dup = await t.post('admin', '/admin/products', body);
    expect(dup.status).toBe(400);
    expect(dup.body.error.details.fields.sku).toContain('already exists');
    for (const bad of [{ price: '0' }, { price: '-5' }, { price: 'free' }, { stock: -1 }, { stock: 1.5 }, { sku: 'a b' }, { name: '' }]) {
      expect((await t.post('admin', '/admin/products', { ...body, sku: 'NEW-ONE', ...bad })).status, JSON.stringify(bad)).toBe(400);
    }

    const s = await signUp();
    const visible = async () => ((await s.get('/me/products')).body.items as Array<{ sku: string; price: string }>).find((p) => p.sku === 'LAMP-DESK');
    expect(await visible()).toMatchObject({ price: '1299.00' });
    expect((await t.put('support', `/admin/products/${made.body.id}`, { price: '1' })).status).toBe(403);
    expect((await t.put('admin', `/admin/products/${made.body.id}`, { price: '999.5', stock: 0 })).body).toMatchObject({ price: '999.50', stock: 0 });
    expect(await visible()).toMatchObject({ price: '999.50', inStock: false });
    expect((await t.put('admin', `/admin/products/${made.body.id}`, { isActive: false })).status).toBe(200);
    expect(await visible()).toBeUndefined();
    expect((await t.put('admin', `/admin/products/${made.body.id}`, {})).status).toBe(400);
    expect((await t.put('admin', `/admin/products/${made.body.id}`, { stock: -3 })).status).toBe(400);
    expect((await t.put('admin', '/admin/products/00000000-0000-4000-8000-000000000000', { stock: 1 })).status).toBe(404);
    expect((await t.put('admin', '/admin/products/not-an-id', { stock: 1 })).status).toBe(404);
    expect((await t.get('warehouse', '/admin/products')).body.find((p: { sku: string }) => p.sku === 'LAMP-DESK')).toMatchObject({ stock: 0, isActive: false });
  });
});

describe('a new customer, start to finish (online payment)', () => {
  it('sign-up → order → pay → ship → deliver → return → refund, with no fixture data', async () => {
    const s = await signUp();
    const before = await stock('MUG-CER');
    const o = await placeOrder(s, [['MUG-CER', 2]], 'ONLINE');
    expect(o.orderNo).toBe('ORD-30001');
    expect(o.status).toBe('PLACED');
    expect(o.totals).toMatchObject({ subtotal: '998.00', shipping: '49.00', grandTotal: '1047.00' }); // under ₹999: shipping applies
    expect(o.payment).toMatchObject({ pendingPayment: true, amountDue: '1047.00' });
    expect(await stock('MUG-CER')).toBe(before - 2);

    // Not paid yet: it can't be shipped, and the customer hasn't been sent a confirmation.
    const early = await ship(o.orderNo);
    expect(early.status).toBe(422);
    expect(early.body.error.code).toBe('PAYMENT_NOT_CAPTURED');
    await t.drain();
    expect(await emails('order_placed')).toBe(0);

    expect((await s.post(`/me/orders/${o.orderNo}/pay`, {}, null)).status).toBe(201);
    await t.drain();
    expect(await emails('order_placed')).toBe(1);
    expect((await s.get(`/me/orders/${o.orderNo}`)).body).toMatchObject({ status: 'CONFIRMED', payment: { pendingPayment: false, paid: '1047.00' } });

    const shipped = await ship(o.orderNo);
    expect(shipped.status).toBe(201);
    expect(shipped.body.status).toBe('SHIPPED');
    const awb = shipped.body.shipments[0].awb as string;
    expect(awb).toBe('SIMO30001A');
    await t.drain();
    expect(await emails('order_shipped')).toBe(1);
    expect((await ship(o.orderNo)).status).toBe(409); // nothing left to ship

    // Anyone with the order number and email can now follow it.
    const me = await t.db.selectFrom('users').select('email').where('id', '=', s.id).executeTakeFirstOrThrow();
    expect((await t.http.post('/api/v1/public/track').send({ orderNo: o.orderNo, email: me.email })).body.shipments[0].awb).toBe(awb);

    await t.courierEvent(awb, 'IN_TRANSIT');
    await t.courierEvent(awb, 'DELIVERED');
    expect((await s.get(`/me/orders/${o.orderNo}`)).body.status).toBe('DELIVERED');

    const ret = await s.post('/me/returns', { orderNo: o.orderNo, method: 'PICKUP', items: [{ orderItemId: o.items[0]!.id, quantity: 1, reasonCode: 'CHANGED_MIND', evidenceFileIds: [] }] });
    expect(ret.status, JSON.stringify(ret.body)).toBe(201);
    await t.pickUpAndReceive(ret.body.returnNo);
    await t.inspectAll(ret.body.returnNo);
    await t.drain();
    const done = (await s.get(`/me/returns/${ret.body.returnNo}`)).body;
    expect(done.status).toBe('COMPLETED');
    expect(done.refund).toMatchObject({ amount: '499.00', status: 'SUCCESSFUL' });
    const pay = await t.db.selectFrom('order_payments as p').innerJoin('orders as o', 'o.id', 'p.order_id').select(['p.captured_amount', 'p.refunded_amount']).where('o.order_no', '=', o.orderNo).executeTakeFirstOrThrow();
    expect(pay).toEqual({ captured_amount: '1047.00', refunded_amount: '499.00' });
    expect((await t.get('admin', '/admin/audit/verify')).body.intact).toBe(true);
  });

  it('gives free shipping from ₹999 and numbers orders in sequence', async () => {
    const s = await signUp();
    const addressId = await s.addAddress();
    const a = await placeOrder(s, [['JEANS-32', 1]], 'ONLINE', addressId);
    const b = await placeOrder(s, [['MUG-CER', 1], ['BOTTLE-750', 1]], 'ONLINE', addressId);
    expect(a.totals).toMatchObject({ shipping: '0.00', grandTotal: '1999.00' });
    expect(b.totals).toMatchObject({ subtotal: '1098.00', shipping: '0.00', grandTotal: '1098.00' });
    expect([a.orderNo, b.orderNo]).toEqual(['ORD-30001', 'ORD-30002']);
    expect((await s.get('/me/orders')).body.items.map((x: { orderNo: string }) => x.orderNo)).toEqual(['ORD-30002', 'ORD-30001']);
  });

  it('cancelling before paying puts the stock back and leaves nothing to pay', async () => {
    const s = await signUp();
    const before = await stock('MUG-CER');
    const o = await placeOrder(s, [['MUG-CER', 3], ['BOTTLE-750', 1]], 'ONLINE'); // 1497 + 599 = 2096
    // Cancel one line: the amount due drops, and only the rest can be paid for.
    const mugs = o.items.find((i) => i.name === 'Ceramic Mug')!;
    expect((await s.post(`/me/orders/${o.orderNo}/cancel`, { reason: 'Changed my mind', items: [{ orderItemId: mugs.id, quantity: 3 }] })).status).toBe(201);
    expect(await stock('MUG-CER')).toBe(before);
    expect((await s.get(`/me/orders/${o.orderNo}`)).body.payment).toMatchObject({ pendingPayment: true, amountDue: '599.00' });
    expect(await t.db.selectFrom('refunds').select('id').execute()).toHaveLength(0); // nothing was paid, so nothing is refunded

    expect((await s.post(`/me/orders/${o.orderNo}/cancel`, { reason: 'Not needed any more' })).status).toBe(201);
    const cancelled = (await s.get(`/me/orders/${o.orderNo}`)).body;
    expect(cancelled.status).toBe('CANCELLED');
    expect(cancelled.payment).toMatchObject({ pendingPayment: false, amountDue: '0.00' });
    const pay = await s.post(`/me/orders/${o.orderNo}/pay`, {}, null);
    expect(pay.status).toBe(409);
    expect(pay.body.error.message).toContain('cancelled');
    expect((await ship(o.orderNo)).status).toBe(422);
    expect((await s.get('/me/orders')).body.items[0].pendingPayment).toBe(false);
  });

  it('charges only for what is left when part of an unpaid order was cancelled', async () => {
    const s = await signUp();
    const o = await placeOrder(s, [['MUG-CER', 1], ['JEANS-32', 1]], 'ONLINE'); // 499 + 1999
    const mug = o.items.find((i) => i.name === 'Ceramic Mug')!;
    await s.post(`/me/orders/${o.orderNo}/cancel`, { reason: 'Ordered twice', items: [{ orderItemId: mug.id, quantity: 1 }] });
    expect((await s.post(`/me/orders/${o.orderNo}/pay`, {}, null)).status).toBe(201);
    expect((await s.get(`/me/orders/${o.orderNo}`)).body.payment.paid).toBe('1999.00');
  });

  it('cancelling a paid, unshipped item refunds it and restocks it', async () => {
    const s = await signUp();
    const before = await stock('JEANS-32');
    const o = await placeOrder(s, [['JEANS-32', 1]], 'ONLINE');
    await s.post(`/me/orders/${o.orderNo}/pay`, {}, null);
    expect((await s.post(`/me/orders/${o.orderNo}/cancel`, { reason: 'Found a better size' })).status).toBe(201);
    await t.drain();
    expect(await stock('JEANS-32')).toBe(before);
    const refund = await t.db.selectFrom('refunds').select(['amount', 'status']).executeTakeFirstOrThrow();
    expect(refund).toEqual({ amount: '1999.00', status: 'SUCCESSFUL' });
    expect((await ship(o.orderNo)).status).toBe(409);
  });
});

describe('cash on delivery', () => {
  it('is confirmed at once, collected on delivery, and refunded by bank transfer after a return', async () => {
    const s = await signUp();
    const o = await placeOrder(s, [['JEANS-32', 1]], 'COD');
    expect(o.status).toBe('CONFIRMED');
    expect(o.payment).toMatchObject({ pendingPayment: false, paid: '0.00', cashOnDelivery: true });
    await t.drain();
    expect(await emails('order_placed')).toBe(1);
    expect((await s.post(`/me/orders/${o.orderNo}/pay`, {}, null)).status).toBe(404); // nothing to pay online

    const awb = (await ship(o.orderNo)).body.shipments[0].awb as string;
    expect((await t.payments(o.orderNo))[0]).toMatchObject({ method: 'COD', captured_amount: '0.00' });
    await t.courierEvent(awb, 'DELIVERED');
    expect((await t.payments(o.orderNo))[0]).toMatchObject({ captured_amount: '1999.00' });
    await t.courierEvent(awb, 'DELIVERED', { eventId: 'again-1' }); // a repeated scan collects nothing more
    expect((await t.payments(o.orderNo))[0]).toMatchObject({ captured_amount: '1999.00' });

    const ret = await s.post('/me/returns', { orderNo: o.orderNo, method: 'PICKUP', items: [{ orderItemId: o.items[0]!.id, quantity: 1, reasonCode: 'SIZE_ISSUE', evidenceFileIds: [] }] });
    expect(ret.status).toBe(201);
    await t.pickUpAndReceive(ret.body.returnNo);
    await t.inspectAll(ret.body.returnNo);
    await t.drain();
    expect((await s.get(`/me/returns/${ret.body.returnNo}`)).body.refund).toMatchObject({ amount: '1999.00', status: 'PENDING_MANUAL' });
  });

  it('collects each package as it arrives, and the full total (with shipping) by the last one', async () => {
    const s = await signUp();
    const o = await placeOrder(s, [['MUG-CER', 1], ['MOUSE-WL', 1]], 'COD'); // 499 + 749 = 1248, free shipping
    const mug = o.items.find((i) => i.name === 'Ceramic Mug')!;
    const first = (await ship(o.orderNo, { items: [{ orderItemId: mug.id, quantity: 1 }] })).body;
    expect(first.status).toBe('PARTIALLY_SHIPPED');
    await t.courierEvent(first.shipments[0].awb, 'DELIVERED');
    expect((await t.payments(o.orderNo))[0]!.captured_amount).toBe('499.00');
    const rest = (await ship(o.orderNo)).body;
    expect(rest.shipments.map((x: { awb: string }) => x.awb)).toEqual(['SIMO30001A', 'SIMO30001B']);
    await t.courierEvent('SIMO30001B', 'DELIVERED');
    expect((await t.payments(o.orderNo))[0]!.captured_amount).toBe('1248.00');

    const small = await placeOrder(s, [['MUG-CER', 1]], 'COD'); // 499 + 49 shipping
    await t.courierEvent((await ship(small.orderNo)).body.shipments[0].awb, 'DELIVERED');
    expect((await t.payments(small.orderNo))[0]!.captured_amount).toBe('548.00');
  });

  it('a cancelled cash order creates no refund, and what is left is collected', async () => {
    const s = await signUp();
    const before = await stock('MUG-CER');
    const o = await placeOrder(s, [['MUG-CER', 2], ['JEANS-32', 1]], 'COD');
    const mugs = o.items.find((i) => i.name === 'Ceramic Mug')!;
    expect((await s.post(`/me/orders/${o.orderNo}/cancel`, { reason: 'Too many', items: [{ orderItemId: mugs.id, quantity: 2 }] })).status).toBe(201);
    await t.drain();
    expect(await t.db.selectFrom('refunds').select('id').execute()).toHaveLength(0);
    expect(await stock('MUG-CER')).toBe(before);
    await t.courierEvent((await ship(o.orderNo)).body.shipments[0].awb, 'DELIVERED');
    expect((await t.payments(o.orderNo))[0]!.captured_amount).toBe('1999.00');
  });

  it('is not offered above the limit', async () => {
    const s = await signUp();
    const before = await stock('BAG-LAPTOP');
    const r = await s.post('/me/orders', { items: await cart([['BAG-LAPTOP', 3]]), addressId: await s.addAddress(), paymentMethod: 'COD' });
    expect(r.status).toBe(400);
    expect(r.body.error.details.fields.paymentMethod).toContain('Cash on delivery');
    expect(await stock('BAG-LAPTOP')).toBe(before); // the failed checkout took no stock
    expect(await t.db.selectFrom('orders').select('id').where('order_no', 'like', 'ORD-3%').execute()).toHaveLength(0);
  });
});

describe('checkout: what it refuses', () => {
  it('validates the cart, the address and the payment method', async () => {
    const s = await signUp();
    const addressId = await s.addAddress();
    const mug = await productId('MUG-CER');
    const good = { items: [{ productId: mug, quantity: 1 }], addressId, paymentMethod: 'ONLINE' };
    for (const bad of [
      { items: [] }, { items: [{ productId: mug, quantity: 0 }] }, { items: [{ productId: mug, quantity: 11 }] }, { items: [{ productId: mug, quantity: 1.5 }] },
      { items: [{ productId: mug, quantity: 1 }, { productId: mug, quantity: 2 }] }, { items: [{ productId: 'nope', quantity: 1 }] },
      { paymentMethod: 'BITCOIN' }, { addressId: 'nope' }, { addressId: undefined },
    ]) {
      expect((await s.post('/me/orders', { ...good, ...bad })).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await s.post('/me/orders', good, null)).status).toBe(400); // no Idempotency-Key
    expect((await t.post('support', '/me/orders', good, { 'Idempotency-Key': key() })).status).toBe(403);
    expect((await t.http.post('/api/v1/me/orders').send(good)).status).toBe(401);
    expect(await t.db.selectFrom('orders').select('id').where('order_no', 'like', 'ORD-3%').execute()).toHaveLength(0);
  });

  it("refuses another customer's address", async () => {
    const a = await signUp();
    const b = await signUp();
    const theirs = await b.addAddress();
    const r = await a.post('/me/orders', { items: await cart([['MUG-CER', 1]]), addressId: theirs, paymentMethod: 'COD' });
    expect(r.status).toBe(400);
    expect(r.body.error.details.fields.addressId).toBeTruthy();
  });

  it('refuses unknown, withdrawn and out-of-stock products without taking any stock', async () => {
    const s = await signUp();
    const addressId = await s.addAddress();
    const mugsBefore = await stock('MUG-CER');
    const order = (items: unknown) => s.post('/me/orders', { items, addressId, paymentMethod: 'ONLINE' });

    const unknown = await order([{ productId: '00000000-0000-4000-8000-000000000000', quantity: 1 }]);
    expect(unknown.status).toBe(409);
    expect(unknown.body.error.code).toBe('OUT_OF_STOCK');

    // Two earbuds exist. Asking for three fails the whole cart, mugs included.
    const tooMany = await order(await cart([['MUG-CER', 2], ['EARBUDS-LTD', 3]]));
    expect(tooMany.status).toBe(409);
    expect(tooMany.body.error).toMatchObject({ code: 'OUT_OF_STOCK', message: 'Only 2 of Wireless Earbuds (limited stock) left.', details: { available: 2 } });
    expect(await stock('MUG-CER')).toBe(mugsBefore);
    expect(await stock('EARBUDS-LTD')).toBe(2);

    await t.db.updateTable('products').set({ is_active: false }).where('sku', '=', 'MUG-CER').execute();
    expect((await order(await cart([['MUG-CER', 1]]))).status).toBe(409);
    await t.db.updateTable('products').set({ stock: 0 }).where('sku', '=', 'BOTTLE-750').execute();
    expect((await order(await cart([['BOTTLE-750', 1]]))).body.error.message).toBe('Steel Water Bottle 750 ml is out of stock.');
  });

  it('two customers racing for the last units: exactly one gets them', async () => {
    const [a, b] = [await signUp(), await signUp()];
    const [addrA, addrB] = [await a.addAddress(), await b.addAddress()];
    const items = await cart([['EARBUDS-LTD', 2]]);
    const [ra, rb] = await Promise.all([
      a.post('/me/orders', { items, addressId: addrA, paymentMethod: 'COD' }),
      b.post('/me/orders', { items, addressId: addrB, paymentMethod: 'COD' }),
    ]);
    expect([ra.status, rb.status].sort()).toEqual([201, 409]);
    expect(await stock('EARBUDS-LTD')).toBe(0);
    expect(await t.db.selectFrom('orders').select('id').where('order_no', 'like', 'ORD-3%').execute()).toHaveLength(1);
  });

  it('a repeated checkout request places one order; a reused key with a different cart is refused', async () => {
    const s = await signUp();
    const addressId = await s.addAddress();
    const before = await stock('MUG-CER');
    const body = { items: await cart([['MUG-CER', 1]]), addressId, paymentMethod: 'COD' };
    const k = key();
    const [first, second] = [await s.post('/me/orders', body, k), await s.post('/me/orders', body, k)];
    expect(first.status).toBe(201);
    expect(second.body.orderNo).toBe(first.body.orderNo);
    expect(await stock('MUG-CER')).toBe(before - 1);
    expect((await s.post('/me/orders', { ...body, paymentMethod: 'ONLINE' }, k)).status).toBe(422);
  });
});

describe('shipping an order: what it refuses', () => {
  it('needs the right role, a real order and units that are left', async () => {
    const s = await signUp();
    const o = await placeOrder(s, [['MUG-CER', 2]], 'COD');
    const item = o.items[0]!.id;
    expect((await ship(o.orderNo, {}, 'warehouse')).status).toBe(403);
    expect((await ship(o.orderNo, {}, 'support')).status).toBe(403);
    expect((await s.post(`/admin/orders/${o.orderNo}/shipments`)).status).toBe(403);
    expect((await ship('ORD-99999')).status).toBe(404);
    expect((await ship(o.orderNo, { items: [{ orderItemId: item, quantity: 3 }] })).status).toBe(409);
    expect((await ship(o.orderNo, { items: [{ orderItemId: item, quantity: 0 }] })).status).toBe(400);
    expect((await ship(o.orderNo, { items: [{ orderItemId: '00000000-0000-4000-8000-000000000000', quantity: 1 }] })).status).toBe(404);
    expect((await ship(o.orderNo, { awb: 'x' })).status).toBe(400);
    expect((await t.post('logistics', `/admin/orders/${o.orderNo}/shipments`, {})).status).toBe(400); // no Idempotency-Key
    expect((await t.ledger(o.orderNo, 1)).shipped_qty).toBe(0); // none of the refused requests shipped anything

    // A tracking number from a real courier is accepted once.
    const real = await ship(o.orderNo, { items: [{ orderItemId: item, quantity: 1 }], awb: 'bd-778812', carrier: 'Blue Dart' });
    expect(real.status).toBe(201);
    expect(real.body.shipments[0]).toMatchObject({ awb: 'BD-778812', carrier: 'Blue Dart' });
    const reused = await ship(o.orderNo, { awb: 'BD-778812' });
    expect(reused.status).toBe(400);
    expect(reused.body.error.details.fields.awb).toContain('already used');
    expect((await t.ledger(o.orderNo, 1)).shipped_qty).toBe(1); // the refused shipment was rolled back
    // Once shipped, the customer can no longer cancel that unit.
    expect((await s.post(`/me/orders/${o.orderNo}/cancel`, { reason: 'Too late?', items: [{ orderItemId: item, quantity: 2 }] })).status).toBe(409);
  });

  it('a repeated ship request creates one shipment', async () => {
    const s = await signUp();
    const o = await placeOrder(s, [['MUG-CER', 1]], 'COD');
    const k = key();
    const send = () => t.post('logistics', `/admin/orders/${o.orderNo}/shipments`, {}, { 'Idempotency-Key': k });
    expect((await send()).status).toBe(201);
    expect((await send()).status).toBe(201);
    expect(await t.db.selectFrom('shipments as sh').innerJoin('orders as o', 'o.id', 'sh.order_id').select('sh.id').where('o.order_no', '=', o.orderNo).execute()).toHaveLength(1);
  });
});

describe('email delivery settings', () => {
  const env = { DATABASE_URL: 'postgres://u:p@localhost:5432/db', JWT_SECRET: 'x'.repeat(40) };
  it('accepts a real SMTP provider and refuses half-filled credentials', () => {
    expect(loadConfig({ ...env })).toMatchObject({ SMTP_HOST: 'localhost', SMTP_PORT: 1025, SMTP_SECURE: false });
    expect(loadConfig({ ...env, SMTP_HOST: 'smtp.example.com', SMTP_PORT: '465', SMTP_USER: 'apikey', SMTP_PASS: 'secret', SMTP_SECURE: 'true' })).toMatchObject({ SMTP_PORT: 465, SMTP_USER: 'apikey', SMTP_SECURE: true });
    expect(() => loadConfig({ ...env, SMTP_USER: 'apikey' })).toThrow(/SMTP_USER and SMTP_PASS/);
    expect(() => loadConfig({ ...env, SMTP_PASS: 'secret' })).toThrow(/SMTP_USER and SMTP_PASS/);
    expect(() => loadConfig({ ...env, SMTP_SECURE: 'yes' })).toThrow();
  });
});
