import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { csvCell, toCsv } from '../src/common/csv.js';
import { NotificationsService } from '../src/modules/notifications/notifications.service.js';
import { bootApp, key, type TestKit } from './helpers.js';

let t: TestKit;
beforeAll(async () => {
  t = await bootApp();
});
afterAll(() => t.close());
beforeEach(() => t.reset());

/** One return waiting for review (₹4,999) and one auto-approved with a pickup booked (₹1,999). */
async function twoReturns() {
  const review = await t.createReturn([{ orderNo: 'ORD-10010', line: 1, qty: 1 }]);
  const auto = await t.createReturn([{ orderNo: 'ORD-10001', line: 2, qty: 1 }]);
  expect(review.status).toBe(201);
  expect(auto.status).toBe(201);
  await t.drain();
  return { reviewNo: review.body.returnNo as string, autoNo: auto.body.returnNo as string };
}

const policyBody = (over: Record<string, unknown> = {}) => ({
  windowDays: 7,
  dayType: 'CALENDAR',
  autoApproveMaxAmount: '2000.00',
  manualReviewReasons: ['DAMAGED', 'WRONG_ITEM'],
  maxPickupAttempts: 3,
  ...over,
});
const putPolicy = async (user: Parameters<TestKit['token']>[0], body: unknown, ifMatch?: string) => {
  const req = t.http.put('/api/v1/admin/policy').set('Authorization', `Bearer ${await t.token(user)}`);
  if (ifMatch) req.set('If-Match', ifMatch);
  return req.send(body as object);
};

describe('staff dashboard and queue counts', () => {
  it('is for staff only', async () => {
    expect((await t.http.get('/api/v1/admin/dashboard')).status).toBe(401);
    expect((await t.get('asha', '/admin/dashboard')).status).toBe(403);
    expect((await t.get('asha', '/admin/queue-counts')).status).toBe(403);
    expect((await t.get('warehouse', '/admin/dashboard')).status).toBe(200);
  });

  it('starts empty and never divides by zero', async () => {
    const counts = (await t.get('support', '/admin/queue-counts')).body;
    expect(counts.review).toEqual({ count: 0, oldestAt: null });
    expect(counts.all.count).toBe(0);
    const d = (await t.get('support', '/admin/dashboard')).body;
    expect(d.last30Days).toMatchObject({ returnsRequested: 0, refundsCompleted: 0, refundedAmount: '0.00', avgHoursToRefund: null });
    expect(d.topReasons).toEqual([]);
    expect(d.refundsNeedingAction.failed).toEqual({ count: 0, amount: '0.00' });
  });

  it('counts each return in the queue of the team that acts on it', async () => {
    await twoReturns();
    const counts = (await t.get('support', '/admin/queue-counts')).body;
    expect(counts.review.count).toBe(1);
    expect(counts.pickup.count).toBe(1);
    expect(counts.warehouse.count).toBe(0);
    expect(counts.all.count).toBe(2);
    expect(Date.parse(counts.review.oldestAt)).toBeLessThanOrEqual(Date.now());

    const d = (await t.get('support', '/admin/dashboard')).body;
    expect(d.queues.review.count).toBe(1);
    expect(d.last30Days.returnsRequested).toBe(2);
    expect(d.last30Days.ordersWithReturn).toBe(2);
    expect(d.last30Days.returnRatePct).toBeGreaterThan(0);
    expect(d.topReasons).toEqual([{ code: 'SIZE_ISSUE', label: 'Size or fit issue', units: 2 }]);
  });

  it('shows refunds that need someone to act, and the time to refund once one completes', async () => {
    await t.setPaymentMode('FAIL');
    const c = await t.post('asha', '/me/orders/ORD-10007/cancel', { reason: 'Ordered by mistake' }, { 'Idempotency-Key': key() });
    expect(c.status).toBe(201);
    await t.drain();
    const failed = (await t.get('finance', '/admin/dashboard')).body;
    expect(failed.refundsNeedingAction.failed.count).toBe(1);
    expect(Number(failed.refundsNeedingAction.failed.amount)).toBeGreaterThan(0);

    await t.setPaymentMode('SUCCESS');
    const { autoNo } = await twoReturns();
    await t.pickUpAndReceive(autoNo);
    await t.inspectAll(autoNo);
    await t.drain();
    const done = (await t.get('finance', '/admin/dashboard')).body;
    expect(done.last30Days.refundsCompleted).toBe(1);
    expect(done.last30Days.refundedAmount).toBe('1999.00');
    expect(done.last30Days.avgHoursToRefund).not.toBeNull();
    expect(done.queues.closed.count).toBe(1);
  });

  it('includes how long a return has waited in the list rows', async () => {
    await twoReturns();
    const list = (await t.get('support', '/admin/returns?status=PENDING_REVIEW')).body;
    expect(list.items).toHaveLength(1);
    expect(Date.parse(list.items[0].updatedAt)).toBeLessThanOrEqual(Date.now());
  });
});

describe('CSV exports', () => {
  it('exports returns as a download, with a status filter, and records the export', async () => {
    const { reviewNo, autoNo } = await twoReturns();
    const all = await t.get('support', '/admin/exports/returns.csv');
    expect(all.status).toBe(200);
    expect(all.headers['content-type']).toContain('text/csv');
    expect(all.headers['content-disposition']).toMatch(/^attachment; filename="returns-\d{4}-\d{2}-\d{2}\.csv"$/);
    const lines = all.text.trim().split('\r\n');
    expect(lines[0]).toContain('Return,Order,Customer,Email,Status');
    expect(lines).toHaveLength(3);
    expect(all.text).toContain(reviewNo);
    expect(all.text).toContain('asha@example.com');
    expect(all.text).toContain('Size or fit issue');

    const filtered = await t.get('support', '/admin/exports/returns.csv?status=PENDING_REVIEW');
    expect(filtered.text).toContain(reviewNo);
    expect(filtered.text).not.toContain(autoNo);

    const logged = await t.db.selectFrom('audit_logs').select(['action', 'after']).where('action', '=', 'export.returns').execute();
    expect(logged).toHaveLength(2);
    expect((await t.get('admin', '/admin/audit/verify')).body.intact).toBe(true);
  });

  it('refuses unknown filters and people without the permission', async () => {
    expect((await t.get('support', '/admin/exports/returns.csv?status=NOT_A_STATUS')).status).toBe(400);
    expect((await t.get('finance', '/admin/exports/refunds.csv?status=NOPE')).status).toBe(400);
    expect((await t.get('asha', '/admin/exports/returns.csv')).status).toBe(403);
    expect((await t.get('warehouse', '/admin/exports/refunds.csv')).status).toBe(403);
    expect((await t.http.get('/api/v1/admin/exports/returns.csv')).status).toBe(401);
  });

  it('exports refunds for finance', async () => {
    await t.post('asha', '/me/orders/ORD-10007/cancel', { reason: 'Ordered by mistake' }, { 'Idempotency-Key': key() });
    await t.drain();
    const r = await t.get('finance', '/admin/exports/refunds.csv?status=SUCCESSFUL');
    expect(r.status).toBe(200);
    expect(r.text).toContain('REF-500001');
    expect(r.text).toContain('CANCELLATION');
    expect((await t.get('finance', '/admin/exports/refunds.csv?status=FAILED')).text.trim().split('\r\n')).toHaveLength(1);
  });

  it('neutralises spreadsheet formulas typed by a customer', async () => {
    await twoReturns();
    await t.db.updateTable('users').set({ name: '=HYPERLINK("http://evil.example","Click")' }).where('email', '=', 'asha@example.com').execute();
    const r = await t.get('support', '/admin/exports/returns.csv');
    expect(r.text).toContain(`"'=HYPERLINK(""http://evil.example"",""Click"")"`);
    expect(r.text).not.toMatch(/,=HYPERLINK/);
  });

  it('csvCell quotes, escapes and formats', () => {
    expect(csvCell(null)).toBe('');
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line\nbreak')).toBe('"line\nbreak"');
    expect(csvCell('+91 98765')).toBe("'+91 98765");
    expect(csvCell('@handle')).toBe("'@handle");
    expect(csvCell(new Date('2026-12-01T10:00:00Z'))).toBe('2026-12-01T10:00:00.000Z');
    expect(toCsv(['A'], [[1]])).toBe('﻿A\r\n1\r\n');
  });
});

describe('internal notes on a return', () => {
  it('lets staff add notes that customers can never read', async () => {
    const { reviewNo } = await twoReturns();
    const added = await t.post('support', `/admin/returns/${reviewNo}/notes`, { body: '  Customer called; says the strap is torn.  ' }, { 'Idempotency-Key': key() });
    expect(added.status).toBe(201);
    expect(added.body).toHaveLength(1);
    expect(added.body[0]).toMatchObject({ body: 'Customer called; says the strap is torn.', authorRole: 'SUPPORT' });

    const seenByWarehouse = await t.get('warehouse', `/admin/returns/${reviewNo}/notes`);
    expect(seenByWarehouse.body).toHaveLength(1);

    expect((await t.get('asha', `/admin/returns/${reviewNo}/notes`)).status).toBe(403);
    expect((await t.post('asha', `/admin/returns/${reviewNo}/notes`, { body: 'hello' }, { 'Idempotency-Key': key() })).status).toBe(403);
    const mine = await t.get('asha', `/me/returns/${reviewNo}`);
    expect(mine.status).toBe(200);
    expect(JSON.stringify(mine.body)).not.toContain('strap is torn');
  });

  it('validates the note and the return', async () => {
    const { reviewNo } = await twoReturns();
    const path = `/admin/returns/${reviewNo}/notes`;
    const blank = await t.post('support', path, { body: '   ' }, { 'Idempotency-Key': key() });
    expect(blank.status).toBe(400);
    expect(blank.body.error.details.fields.body).toBeTruthy();
    expect((await t.post('support', path, {}, { 'Idempotency-Key': key() })).status).toBe(400);
    expect((await t.post('support', path, { body: 'x'.repeat(1001) }, { 'Idempotency-Key': key() })).status).toBe(400);
    expect((await t.post('support', path, { body: 'x'.repeat(1000) }, { 'Idempotency-Key': key() })).status).toBe(201);
    expect((await t.post('support', path, { body: 'No key' })).status).toBe(400);
    expect((await t.post('support', '/admin/returns/RMA-999999/notes', { body: 'Nope' }, { 'Idempotency-Key': key() })).status).toBe(404);
    expect((await t.get('support', '/admin/returns/RMA-999999/notes')).status).toBe(404);
  });

  it('a repeated request adds the note once; a reused key with new text is refused', async () => {
    const { reviewNo } = await twoReturns();
    const k = key();
    const path = `/admin/returns/${reviewNo}/notes`;
    expect((await t.post('support', path, { body: 'First' }, { 'Idempotency-Key': k })).status).toBe(201);
    expect((await t.post('support', path, { body: 'First' }, { 'Idempotency-Key': k })).status).toBe(201);
    expect((await t.get('support', path)).body).toHaveLength(1);
    expect((await t.post('support', path, { body: 'Different' }, { 'Idempotency-Key': k })).status).toBe(422);
  });

  it('keeps script-like text as plain text and audits without storing the note text', async () => {
    const { reviewNo } = await twoReturns();
    const text = '<script>alert(1)</script>';
    const r = await t.post('support', `/admin/returns/${reviewNo}/notes`, { body: text }, { 'Idempotency-Key': key() });
    expect(r.body[0].body).toBe(text);
    const entry = await t.db.selectFrom('audit_logs').select(['after']).where('action', '=', 'return.note_added').executeTakeFirstOrThrow();
    expect(JSON.stringify(entry.after)).not.toContain('alert');
  });
});

describe('return policy editor', () => {
  it('lets every staff role read the policy but only an admin change it', async () => {
    const r = await t.get('support', '/admin/policy');
    expect(r.status).toBe(200);
    expect(r.headers.etag).toBe('"1"');
    expect(r.body).toMatchObject({ version: 1, windowDays: 7, autoApproveMaxAmount: '2000.00', maxPickupAttempts: 3 });
    expect(r.body.reasons.map((x: { code: string }) => x.code)).toContain('DAMAGED');

    expect((await t.get('asha', '/admin/policy')).status).toBe(403);
    expect((await putPolicy('support', policyBody({ windowDays: 30 }), '"1"')).status).toBe(403);
    expect((await putPolicy('finance', policyBody({ windowDays: 30 }), '"1"')).status).toBe(403);
    expect((await t.get('support', '/admin/policy')).body.version).toBe(1);
  });

  it('refuses bad input and stale versions', async () => {
    expect((await putPolicy('admin', policyBody({ windowDays: 30 }))).status).toBe(400); // no If-Match
    expect((await putPolicy('admin', policyBody({ windowDays: 30 }), '"7"')).status).toBe(412);
    for (const bad of [
      { windowDays: 0 }, { windowDays: 91 }, { windowDays: 1.5 }, { dayType: 'LUNAR' }, { autoApproveMaxAmount: '-5' },
      { autoApproveMaxAmount: 'abc' }, { autoApproveMaxAmount: '10.999' }, { maxPickupAttempts: 0 }, { maxPickupAttempts: 6 },
      { manualReviewReasons: ['DAMAGED', 'DAMAGED'] },
    ]) {
      expect((await putPolicy('admin', policyBody(bad), '"1"')).status, JSON.stringify(bad)).toBe(400);
    }
    const unknown = await putPolicy('admin', policyBody({ manualReviewReasons: ['NOT_A_REASON'] }), '"1"');
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.details.fields.manualReviewReasons).toContain('NOT_A_REASON');
    expect((await t.get('admin', '/admin/policy')).body.version).toBe(1);
  });

  it('TC-RT-022: publishes a new version for new returns; existing returns keep theirs', async () => {
    const before = await t.createReturn([{ orderNo: 'ORD-10010', line: 1, qty: 1 }]);
    expect(before.body.status).toBe('PENDING_REVIEW'); // ₹4,999 is above the ₹2,000 limit
    const oldPolicyId = (await t.returnRow(before.body.returnNo)).policy_id;

    const pub = await putPolicy('admin', policyBody({ windowDays: 10, autoApproveMaxAmount: '5000', manualReviewReasons: [] }), '"1"');
    expect(pub.status).toBe(200);
    expect(pub.body).toMatchObject({ version: 2, windowDays: 10, autoApproveMaxAmount: '5000.00', manualReviewReasons: [] });

    expect((await t.returnRow(before.body.returnNo)).policy_id).toBe(oldPolicyId);
    const active = await t.db.selectFrom('return_policies').select(['id', 'version']).where('is_active', '=', true).execute();
    expect(active).toHaveLength(1);
    expect(active[0]!.id).not.toBe(oldPolicyId);

    expect((await t.get('asha', '/me/orders/ORD-10001/return-eligibility')).body.policy.windowDays).toBe(10);
    const after = await t.createReturn([{ orderNo: 'ORD-10001', line: 1, qty: 2 }, { orderNo: 'ORD-10001', line: 2, qty: 1 }]);
    expect(after.status).toBe(201);
    expect(after.body.status).not.toBe('PENDING_REVIEW'); // ₹3,597 is now under the ₹5,000 limit

    const logged = await t.db.selectFrom('audit_logs').select(['before', 'after']).where('action', '=', 'policy.published').executeTakeFirstOrThrow();
    expect(logged.before).toMatchObject({ version: 1, window_days: 7 });
    expect(logged.after).toMatchObject({ version: 2, window_days: 10 });
    expect((await putPolicy('admin', policyBody({ windowDays: 12 }), '"1"')).status).toBe(412); // the old version is now stale
  });

  it('saving without changes does not create a new version', async () => {
    const r = await putPolicy('admin', policyBody(), '"1"');
    expect(r.status).toBe(200);
    expect(r.body.version).toBe(1);
    expect(await t.db.selectFrom('return_policies').select('id').execute()).toHaveLength(1);
  });
});

describe('public order tracking', () => {
  const track = (body: unknown) => t.http.post('/api/v1/public/track').send(body as object);

  it('finds an order by number and email without signing in, and shows only tracking details', async () => {
    const r = await track({ orderNo: ' ord-10002 ', email: ' Asha@Example.com ' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ orderNo: 'ORD-10002', status: 'PARTIALLY_DELIVERED', pendingPayment: false, deliverTo: { city: 'Bengaluru' } });
    expect(r.body.shipments).toHaveLength(2);
    expect(r.body.shipments[0].events.length).toBeGreaterThan(0);
    expect(r.body.items.map((i: { name: string }) => i.name)).toContain('Steel Water Bottle 750 ml');
    const raw = JSON.stringify(r.body);
    for (const secret of ['2nd Cross', '9876500001', '560038', '3696', '2499', 'CARD', 'customer', 'refund']) expect(raw, secret).not.toContain(secret);
  });

  it('gives the same answer for a wrong email and an unknown order', async () => {
    const wrongEmail = await track({ orderNo: 'ORD-10002', email: 'ravi@example.com' });
    const unknown = await track({ orderNo: 'ORD-99999', email: 'asha@example.com' });
    expect(wrongEmail.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(wrongEmail.body.error.message).toBe(unknown.body.error.message);
    expect(wrongEmail.body.error.code).toBe('NOT_FOUND');
  });

  it('validates input', async () => {
    expect((await track({})).status).toBe(400);
    expect((await track({ orderNo: 'ORD-10002' })).status).toBe(400);
    expect((await track({ orderNo: 'ORD-10002', email: 'not-an-email' })).status).toBe(400);
    expect((await track({ orderNo: "ORD-1' OR '1'='1", email: 'asha@example.com' })).status).toBe(400);
    expect((await track({ orderNo: 'x'.repeat(200), email: 'asha@example.com' })).status).toBe(400);
    expect((await track('nonsense')).status).toBe(400);
  });

  it('rate-limits failed lookups without blocking sign-in', async () => {
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await track({ orderNo: `ORD-9${i}000`, email: 'asha@example.com' })).status;
    expect(last).toBe(429);
    expect((await track({ orderNo: 'ORD-10002', email: 'asha@example.com' })).status).toBe(429);
    expect((await t.http.post('/api/v1/auth/login').send({ email: 'asha@example.com', password: 'Password@123' })).status).toBe(200);
  });

  it('successful lookups are never counted', async () => {
    for (let i = 0; i < 15; i++) expect((await track({ orderNo: 'ORD-10002', email: 'asha@example.com' })).status).toBe(200);
  });
});

describe('platform hardening', () => {
  it('sends security headers on successes and errors, and hides the framework', async () => {
    for (const r of [await t.http.get('/api/v1/health'), await t.http.get('/api/v1/me/orders'), await t.http.get('/api/v1/nope')]) {
      expect(r.headers['x-content-type-options']).toBe('nosniff');
      expect(r.headers['x-frame-options']).toBe('DENY');
      expect(r.headers['referrer-policy']).toBe('no-referrer');
      expect(r.headers['content-security-policy']).toContain("default-src 'none'");
      expect(r.headers['cache-control']).toBe('no-store');
      expect(r.headers['x-powered-by']).toBeUndefined();
    }
  });

  it('keeps sign-in failures in the database and lifts the limit when the window ends', async () => {
    const bad = () => t.http.post('/api/v1/auth/login').send({ email: 'asha@example.com', password: 'wrong' });
    for (let i = 0; i < 10; i++) expect((await bad()).status).toBe(401);
    const row = await t.db.selectFrom('rate_limits').selectAll().where('key', 'like', 'login:%').executeTakeFirstOrThrow();
    expect(row.count).toBe(10);
    // Even the right password is refused while the address is limited.
    expect((await t.http.post('/api/v1/auth/login').send({ email: 'asha@example.com', password: 'Password@123' })).status).toBe(429);

    await sql`update rate_limits set expires_at = now() - interval '1 second'`.execute(t.db);
    expect((await bad()).status).toBe(401);
    expect((await t.db.selectFrom('rate_limits').select('count').where('key', 'like', 'login:%').executeTakeFirstOrThrow()).count).toBe(1);
  });

  it('never counts successful sign-ins or invalid request bodies', async () => {
    for (let i = 0; i < 15; i++) expect((await t.http.post('/api/v1/auth/login').send({ email: 'asha@example.com', password: 'Password@123' })).status).toBe(200);
    for (let i = 0; i < 15; i++) expect((await t.http.post('/api/v1/auth/login').send({ email: 'nope' })).status).toBe(400);
    expect(await t.db.selectFrom('rate_limits').select('key').execute()).toHaveLength(0);
  });
});

describe('order list and emails', () => {
  it('lists the first item and flags an order that is waiting for payment', async () => {
    const items = (await t.get('asha', '/me/orders?limit=50')).body.items as Array<{ orderNo: string; firstItemName: string; pendingPayment: boolean }>;
    const unpaid = items.find((o) => o.orderNo === 'ORD-10008')!;
    expect(unpaid).toMatchObject({ firstItemName: 'Wireless Mouse', pendingPayment: true });
    expect(items.filter((o) => o.pendingPayment).map((o) => o.orderNo)).toEqual(['ORD-10008']);
    expect(items.find((o) => o.orderNo === 'ORD-10004')!.pendingPayment).toBe(false); // cash on delivery is not "unpaid"

    expect((await t.post('asha', '/me/orders/ORD-10008/pay')).status).toBe(201);
    const after = (await t.get('asha', '/me/orders?limit=50')).body.items as Array<{ orderNo: string; pendingPayment: boolean }>;
    expect(after.find((o) => o.orderNo === 'ORD-10008')!.pendingPayment).toBe(false);
  });

  it('sends an HTML email with a link, escaping anything staff or customers typed', async () => {
    const asha = await t.db.selectFrom('users').select('id').where('email', '=', 'asha@example.com').executeTakeFirstOrThrow();
    const sent: Array<{ html?: string; text?: string; subject?: string }> = [];
    const transport = { sendMail: async (m: { html?: string; text?: string; subject?: string }) => void sent.push(m) };
    await t.app.get(NotificationsService).send(
      { template: 'return_rejected', userId: asha.id, data: { returnNo: 'RMA-100001', reason: '<script>alert("x")</script> & more' }, dedupeKey: `test:${key()}` },
      transport as never,
    );
    expect(sent).toHaveLength(1);
    const { html, text } = sent[0]!;
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; more');
    expect(html).not.toContain('<script>');
    expect(html).toContain('href="http://localhost:5173/returns/RMA-100001"');
    expect(text).toContain('View your return: http://localhost:5173/returns/RMA-100001');
  });
});
