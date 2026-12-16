import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bootApp, key, type TestKit } from './helpers.js';

let t: TestKit;
beforeAll(async () => {
  t = await bootApp();
});
afterAll(() => t.close());
beforeEach(() => t.reset());

describe('sign-in and permissions (BL-02)', () => {
  it('signs in with the seeded password and rejects a wrong one with the same message', async () => {
    const ok = await t.http.post('/api/v1/auth/login').send({ email: 'asha@example.com', password: 'Password@123' });
    expect(ok.status).toBe(200);
    expect(ok.body.user).toMatchObject({ role: 'CUSTOMER', permissions: ['me'] });

    const bad = await t.http.post('/api/v1/auth/login').send({ email: 'asha@example.com', password: 'nope' });
    const unknown = await t.http.post('/api/v1/auth/login').send({ email: 'nobody@example.com', password: 'nope' });
    expect(bad.status).toBe(401);
    expect(unknown.body.error.message).toBe(bad.body.error.message);
  });

  it('rate-limits repeated sign-in attempts', async () => {
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await t.http.post('/api/v1/auth/login').send({ email: 'x@example.com', password: 'y' })).status;
    expect(last).toBe(429);
  });

  it('requires a token and returns the standard error body with a correlation ID', async () => {
    const r = await t.http.get('/api/v1/me/orders');
    expect(r.status).toBe(401);
    expect(r.body.error).toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(r.body.error.correlationId).toBe(r.headers['x-correlation-id']);
  });

  it('rejects a forged token', async () => {
    const r = await t.http.get('/api/v1/me/orders').set('Authorization', 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.bad');
    expect(r.status).toBe(401);
  });

  it('TC-SEC-002: a customer cannot call staff routes; staff without the permission cannot act', async () => {
    expect((await t.get('asha', '/admin/returns')).status).toBe(403);
    expect((await t.get('warehouse', '/admin/refunds')).status).toBe(403);
    expect((await t.get('finance', '/admin/audit')).status).toBe(403);
    expect((await t.get('support', '/me/orders')).status).toBe(403);
    expect((await t.put('warehouse', '/admin/simulator/payment-mode', { mode: 'FAIL' })).status).toBe(403);
  });

  it('health check is public', async () => {
    const r = await t.http.get('/api/v1/health');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'ok', db: 'up' });
  });
});

describe('My Orders (US-01)', () => {
  it('lists only my orders, newest first, with cursor paging', async () => {
    const page1 = await t.get('asha', '/me/orders?limit=5');
    expect(page1.status).toBe(200);
    expect(page1.body.items).toHaveLength(5);
    expect(page1.body.items.every((o: { orderNo: string }) => o.orderNo.startsWith('ORD-1'))).toBe(true);
    const dates = page1.body.items.map((o: { placedAt: string }) => Date.parse(o.placedAt));
    expect([...dates].sort((a, b) => b - a)).toEqual(dates);

    const seen = new Set(page1.body.items.map((o: { orderNo: string }) => o.orderNo));
    let cursor = page1.body.nextCursor;
    while (cursor) {
      const next = await t.get('asha', `/me/orders?limit=5&cursor=${cursor}`);
      for (const o of next.body.items) {
        expect(seen.has(o.orderNo)).toBe(false);
        seen.add(o.orderNo);
      }
      cursor = next.body.nextCursor;
    }
    expect(seen.size).toBe(11);
    expect(seen.has('ORD-20001')).toBe(false);
  });

  it('TC-SEC-001: another customer\'s order or return is "not found", never "forbidden"', async () => {
    const r = await t.get('asha', '/me/orders/ORD-20001');
    expect(r.status).toBe(404);
    expect(r.body.error.code).toBe('NOT_FOUND');
    expect((await t.get('asha', '/me/orders/ORD-20001/return-eligibility')).status).toBe(404);
    const ravi = await t.createReturn([{ orderNo: 'ORD-20001', line: 1, qty: 1 }], { user: 'ravi' });
    expect(ravi.status).toBe(201);
    expect((await t.get('asha', `/me/returns/${ravi.body.returnNo}`)).status).toBe(404);
    expect((await t.post('asha', `/me/returns/${ravi.body.returnNo}/cancel`, {}, { 'Idempotency-Key': key() })).status).toBe(404);
  });

  it('TC-OT-004: shows a split order with each shipment, its items and timeline', async () => {
    const r = await t.get('asha', '/me/orders/ORD-10002');
    expect(r.status).toBe(200);
    expect(r.headers.etag).toBe(`"${r.body.version}"`);
    expect(r.body.status).toBe('PARTIALLY_DELIVERED');
    expect(r.body.shipments).toHaveLength(2);
    const [a, b] = r.body.shipments;
    expect(a).toMatchObject({ awb: 'SIMO10002A', status: 'DELIVERED' });
    expect(a.items).toHaveLength(2);
    expect(b).toMatchObject({ awb: 'SIMO10002B', status: 'IN_TRANSIT' });
    expect(a.events[0].status).toBe('DELIVERED'); // newest first
    expect(r.body.timeline.map((x: { to: string }) => x.to)).toEqual(['PLACED', 'CONFIRMED', 'PARTIALLY_SHIPPED', 'PARTIALLY_DELIVERED']);
    expect(r.body.totals.grandTotal).toBe('3696.00');
  });

  it('hides return shipments and internal details from the customer view', async () => {
    const c = await t.createReturn([{ orderNo: 'ORD-10001', line: 2, qty: 1 }]);
    await t.drain();
    const mine = await t.get('asha', '/me/orders/ORD-10001');
    expect(mine.body.shipments.every((s: { direction: string }) => s.direction === 'OUTBOUND')).toBe(true);
    const staff = await t.get('support', '/admin/orders/ORD-10001');
    expect(staff.body.shipments.some((s: { direction: string }) => s.direction === 'RETURN')).toBe(true);
    expect(staff.body.customer.email).toBe('asha@example.com');
    expect(mine.body.returns[0]).toMatchObject({ returnNo: c.body.returnNo, label: 'Pickup scheduled' });
  });

  it('staff can search orders', async () => {
    const r = await t.get('support', '/admin/orders?q=ravi');
    expect(r.body.items.map((o: { orderNo: string }) => o.orderNo)).toEqual(['ORD-20001']);
  });
});

describe('Cancel before shipping (US-07 / FR-OT-034, FR-OT-036)', () => {
  it('TC-OT-019: cancels one item and refunds exactly that line', async () => {
    const lamp = await t.itemId('ORD-10007', 1);
    const r = await t.post('asha', '/me/orders/ORD-10007/cancel', { reason: 'Ordered by mistake', items: [{ orderItemId: lamp, quantity: 1 }] }, { 'Idempotency-Key': key() });
    expect(r.status).toBe(201);
    expect(r.body.status).toBe('PARTIALLY_CANCELLED');
    expect(r.body.refunds).toHaveLength(1);
    expect(r.body.refunds[0]).toMatchObject({ amount: '899.00', sourceType: 'CANCELLATION' });
    await t.drain();
    const after = await t.get('asha', '/me/orders/ORD-10007');
    expect(after.body.refunds[0].status).toBe('SUCCESSFUL');
    expect((await t.payments('ORD-10007'))[0]!.refunded_amount).toBe('899.00');
  });

  it('TC-OT-018: cancelling the whole order also refunds shipping', async () => {
    const r = await t.post('asha', '/me/orders/ORD-10007/cancel', { reason: 'No longer needed' }, { 'Idempotency-Key': key() });
    expect(r.status).toBe(201);
    expect(r.body.status).toBe('CANCELLED');
    expect(r.body.refunds[0].amount).toBe('1446.00'); // 899 + 2×249 + 49 shipping
    await t.drain();
    expect((await t.payments('ORD-10007'))[0]!.refunded_amount).toBe('1446.00');
  });

  it('refuses to cancel shipped items and sends no refund', async () => {
    const shipped = await t.itemId('ORD-10001', 1);
    const r = await t.post('asha', '/me/orders/ORD-10001/cancel', { reason: 'Changed my mind', items: [{ orderItemId: shipped, quantity: 1 }] }, { 'Idempotency-Key': key() });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('ORDER_NOT_CANCELLABLE');
    expect(await t.db.selectFrom('refunds').select('id').execute()).toHaveLength(0);
  });

  it('a repeated cancel with the same key is replayed, not run twice', async () => {
    const k = key();
    const body = { reason: 'Ordered by mistake' };
    const a = await t.post('asha', '/me/orders/ORD-10007/cancel', body, { 'Idempotency-Key': k });
    const b = await t.post('asha', '/me/orders/ORD-10007/cancel', body, { 'Idempotency-Key': k });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.body).toEqual(a.body);
    expect(await t.db.selectFrom('cancellations').select('id').execute()).toHaveLength(1);
  });

  it('validates the reason', async () => {
    const r = await t.post('asha', '/me/orders/ORD-10007/cancel', { reason: '' }, { 'Idempotency-Key': key() });
    expect(r.status).toBe(400);
    expect(r.body.error.details.fields.reason).toBeDefined();
  });
});

describe('sign-in rate limit counts failures only', () => {
  it('many successful sign-ins in a row are never blocked', async () => {
    for (let i = 0; i < 15; i++) {
      const r = await t.http.post('/api/v1/auth/login').send({ email: 'support@otr.local', password: 'Password@123' });
      expect(r.status).toBe(200);
    }
  });
});
