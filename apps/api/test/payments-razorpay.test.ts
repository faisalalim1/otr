import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CONFIG } from '../src/common/tokens.js';
import type { AppConfig } from '../src/config.js';
import { PAYMENT_GATEWAYS, type PaymentGateways } from '../src/integrations/payments/payment-gateway.js';
import { checkEmail, checkRazorpay } from '../src/tools/check-integrations.js';
import { bootApp, key, type TestKit } from './helpers.js';

/**
 * The online payment flow with Razorpay switched on. Razorpay itself is replaced by a
 * stand-in that records what we ask it, so these tests show exactly what the app would
 * send and how it reacts to each answer. (A run against real test keys is a manual step.)
 */
let t: TestKit;
let cfg: AppConfig;
let gateways: PaymentGateways;

type RzpPayment = { id: string; status: string; amount: number; method: string; order_id: string };
class StandInRazorpay {
  provider = 'RAZORPAY' as const;
  orders: Array<{ id: string; amountPaise: bigint; receipt: string }> = [];
  payments: RzpPayment[] = [];
  captured: Array<{ id: string; amount: bigint }> = [];
  down = false;
  async createOrder(amountPaise: bigint, receipt: string) {
    if (this.down) throw new Error('Razorpay order failed (503)');
    const id = `order_${this.orders.length + 1}`;
    this.orders.push({ id, amountPaise, receipt });
    return id;
  }
  async orderPayments(orderId: string) {
    if (this.down) throw new Error('Razorpay order lookup failed (503)');
    return this.payments.filter((p) => p.order_id === orderId);
  }
  async fetchPayment(paymentId: string) {
    const p = this.payments.find((x) => x.id === paymentId);
    if (!p) throw new Error('Razorpay payment lookup failed (404)');
    return p;
  }
  async capture(paymentId: string, amount: bigint) {
    this.captured.push({ id: paymentId, amount });
    this.payments.find((p) => p.id === paymentId)!.status = 'captured';
    return 'captured';
  }
  verifyCheckoutSignature(orderId: string, paymentId: string, signature: string) {
    return signature === `sig:${orderId}:${paymentId}`;
  }
  /** What the customer does in Razorpay's window. */
  customerPays(orderId: string, status = 'captured', method = 'upi') {
    const order = this.orders.find((o) => o.id === orderId)!;
    const p = { id: `pay_${this.payments.length + 1}`, status, amount: Number(order.amountPaise), method, order_id: orderId };
    this.payments.push(p);
    return p;
  }
}
let rzp: StandInRazorpay;

beforeAll(async () => {
  t = await bootApp();
  cfg = t.app.get(CONFIG);
  gateways = t.app.get(PAYMENT_GATEWAYS);
});
afterAll(() => t.close());
beforeEach(async () => {
  await t.reset();
  rzp = new StandInRazorpay();
  cfg.PAYMENT_PROVIDER = 'razorpay';
  cfg.RAZORPAY_KEY_ID = 'rzp_test_standin';
  gateways.RAZORPAY = rzp as never;
});

const asha = {
  post: (path: string, body: unknown = {}) => t.post('asha', path, body, { 'Idempotency-Key': key() }),
  get: (path: string) => t.get('asha', path),
};
async function unpaidOrder(lines: Array<[string, number]> = [['JEANS-32', 1]]) {
  const items = await Promise.all(lines.map(async ([sku, quantity]) => ({ productId: (await t.db.selectFrom('products').select('id').where('sku', '=', sku).executeTakeFirstOrThrow()).id, quantity })));
  const addressId = (await asha.get('/me/addresses')).body[0].id;
  const r = await asha.post('/me/orders', { items, addressId, paymentMethod: 'ONLINE' });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as { orderNo: string; items: Array<{ id: string; name: string }> };
}
const pay = (orderNo: string) => t.post('asha', `/me/orders/${orderNo}/pay`);
const verify = (orderNo: string, orderId: string, paymentId: string, signature = `sig:${orderId}:${paymentId}`) =>
  t.post('asha', `/me/orders/${orderNo}/pay/verify`, { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature });
const payment = async (orderNo: string) => (await t.db.selectFrom('order_payments as p').innerJoin('orders as o', 'o.id', 'p.order_id').select(['p.status', 'p.method', 'p.provider', 'p.captured_amount', 'p.provider_payment_id']).where('o.order_no', '=', orderNo).executeTakeFirstOrThrow());

describe('paying with Razorpay', () => {
  it('opens a Razorpay order for the exact amount and confirms the order once the payment is verified', async () => {
    const o = await unpaidOrder();
    const start = await pay(o.orderNo);
    expect(start.status).toBe(201);
    expect(start.body).toMatchObject({ provider: 'RAZORPAY', paid: false, keyId: 'rzp_test_standin', razorpayOrderId: 'order_1', amountPaise: 199900, currency: 'INR', prefill: { email: 'asha@example.com' } });
    expect(JSON.stringify(start.body)).not.toContain('SECRET');
    expect(rzp.orders).toEqual([{ id: 'order_1', amountPaise: 199900n, receipt: o.orderNo }]);
    expect((await payment(o.orderNo)).status).toBe('PENDING'); // opening the window is not paying

    const paid = rzp.customerPays('order_1');
    const done = await verify(o.orderNo, 'order_1', paid.id);
    expect(done.status).toBe(201);
    expect(done.body).toEqual({ provider: 'RAZORPAY', paid: true });
    expect(await payment(o.orderNo)).toEqual({ status: 'CAPTURED', method: 'UPI', provider: 'RAZORPAY', captured_amount: '1999.00', provider_payment_id: 'pay_1' });
    expect((await asha.get(`/me/orders/${o.orderNo}`)).body).toMatchObject({ status: 'CONFIRMED', payment: { pendingPayment: false, paid: '1999.00' } });
    await t.drain();
    expect(await t.db.selectFrom('notifications').select('id').where('template', '=', 'order_placed').execute()).toHaveLength(1);

    expect((await verify(o.orderNo, 'order_1', paid.id)).status).toBe(409); // already paid
    expect((await pay(o.orderNo)).status).toBe(409);
  });

  it('refuses a forged or mismatched confirmation and leaves the order unpaid', async () => {
    const o = await unpaidOrder();
    await pay(o.orderNo);
    const paid = rzp.customerPays('order_1');
    expect((await verify(o.orderNo, 'order_1', paid.id, 'forged')).status).toBe(400);
    expect((await verify(o.orderNo, 'order_999', paid.id)).status).toBe(400); // a different Razorpay order
    expect((await t.post('asha', `/me/orders/${o.orderNo}/pay/verify`, { razorpay_order_id: 'order_1' })).status).toBe(400);
    expect((await t.post('ravi', `/me/orders/${o.orderNo}/pay/verify`, { razorpay_order_id: 'order_1', razorpay_payment_id: paid.id, razorpay_signature: `sig:order_1:${paid.id}` })).status).toBe(404);
    expect((await payment(o.orderNo)).status).toBe('PENDING');
    expect((await t.post('logistics', `/admin/orders/${o.orderNo}/shipments`, {}, { 'Idempotency-Key': key() })).status).toBe(422);
  });

  it('does not accept a payment that failed', async () => {
    const o = await unpaidOrder();
    await pay(o.orderNo);
    const failed = rzp.customerPays('order_1', 'failed');
    const r = await verify(o.orderNo, 'order_1', failed.id);
    expect(r.status).toBe(400);
    expect(r.body.error.message).toContain('failed');
    expect((await payment(o.orderNo)).status).toBe('PENDING');
  });

  it('captures an authorised payment for exactly the authorised amount', async () => {
    const o = await unpaidOrder();
    await pay(o.orderNo);
    const held = rzp.customerPays('order_1', 'authorized', 'card');
    expect((await verify(o.orderNo, 'order_1', held.id)).status).toBe(201);
    expect(rzp.captured).toEqual([{ id: held.id, amount: 199900n }]);
    expect(await payment(o.orderNo)).toMatchObject({ status: 'CAPTURED', method: 'CARD', captured_amount: '1999.00' });
  });

  it('recovers a payment when the customer paid and then closed the tab, without charging twice', async () => {
    const o = await unpaidOrder();
    await pay(o.orderNo);
    rzp.customerPays('order_1'); // paid at Razorpay, but our confirmation step never ran
    expect((await payment(o.orderNo)).status).toBe('PENDING');

    const again = await pay(o.orderNo); // the customer presses Pay again
    expect(again.status).toBe(201);
    expect(again.body).toEqual({ provider: 'RAZORPAY', paid: true, recovered: true });
    expect(rzp.orders).toHaveLength(1); // no second payment window was opened
    expect(await payment(o.orderNo)).toMatchObject({ status: 'CAPTURED', captured_amount: '1999.00', provider_payment_id: 'pay_1' });
    await t.drain();
    expect(await t.db.selectFrom('notifications').select('id').where('template', '=', 'order_placed').execute()).toHaveLength(1);
  });

  it('records what was actually paid when items were cancelled after the payment window opened', async () => {
    const o = await unpaidOrder([['MUG-CER', 1], ['JEANS-32', 1]]); // 499 + 1999
    await pay(o.orderNo); // Razorpay order for 2498
    const mug = o.items.find((i) => i.name === 'Ceramic Mug')!;
    expect((await asha.post(`/me/orders/${o.orderNo}/cancel`, { reason: 'Changed my mind', items: [{ orderItemId: mug.id, quantity: 1 }] })).status).toBe(201);
    const paid = rzp.customerPays('order_1'); // the customer still pays the old amount
    expect((await verify(o.orderNo, 'order_1', paid.id)).status).toBe(201);
    // The full 2498 is recorded, so the extra 499 is refundable rather than lost.
    expect((await payment(o.orderNo)).captured_amount).toBe('2498.00');
  });

  it('a new Pay press after a cancellation asks for the reduced amount', async () => {
    const o = await unpaidOrder([['MUG-CER', 1], ['JEANS-32', 1]]);
    const mug = o.items.find((i) => i.name === 'Ceramic Mug')!;
    await asha.post(`/me/orders/${o.orderNo}/cancel`, { reason: 'Changed my mind', items: [{ orderItemId: mug.id, quantity: 1 }] });
    expect((await pay(o.orderNo)).body.amountPaise).toBe(199900);
  });

  it('says so plainly when Razorpay is down or not set up, and keeps the order', async () => {
    const o = await unpaidOrder();
    rzp.down = true;
    const down = await pay(o.orderNo);
    expect(down.status).toBe(500);
    expect(JSON.stringify(down.body)).not.toContain('503'); // internals are not leaked to the customer
    gateways.RAZORPAY = null;
    const missing = await pay(o.orderNo);
    expect(missing.status).toBe(503);
    expect(missing.body.error.message).toContain('not set up');
    expect((await asha.get(`/me/orders/${o.orderNo}`)).body.payment.pendingPayment).toBe(true);
  });
});

describe('pnpm check:integrations', () => {
  const base = { DATABASE_URL: 'x', JWT_SECRET: 'x', SMTP_HOST: 'localhost', SMTP_PORT: 1, SMTP_SECURE: false, MAIL_FROM: 'a@b.c' } as unknown as AppConfig;
  const answer = (status: number) => (async () => new Response('{}', { status })) as unknown as typeof fetch;

  it('reports Razorpay keys as accepted, refused, or not in use, and never prints the secret', async () => {
    const rz = { ...base, PAYMENT_PROVIDER: 'razorpay', RAZORPAY_KEY_ID: 'rzp_test_abc', RAZORPAY_KEY_SECRET: 'TOPSECRET' } as AppConfig;
    const ok = await checkRazorpay(rz, answer(200));
    expect(ok).toMatchObject({ ok: true });
    expect(ok.detail).toContain('TEST mode');
    expect((await checkRazorpay({ ...rz, RAZORPAY_KEY_ID: 'rzp_live_abc' } as AppConfig, answer(200))).detail).toContain('LIVE mode (real money)');
    const refused = await checkRazorpay(rz, answer(401));
    expect(refused.ok).toBe(false);
    expect(refused.detail).toContain('refused the keys');
    const offline = await checkRazorpay(rz, (async () => { throw new Error('getaddrinfo ENOTFOUND'); }) as unknown as typeof fetch);
    expect(offline.ok).toBe(false);
    for (const r of [ok, refused, offline]) expect(r.detail).not.toContain('TOPSECRET');
    expect((await checkRazorpay({ ...base, PAYMENT_PROVIDER: 'fake' } as AppConfig, answer(500))).detail).toContain('Not in use');
  });

  it('reports an email server it cannot reach', async () => {
    const r = await checkEmail(base); // nothing listens on port 1
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('localhost:1');
  });
});
