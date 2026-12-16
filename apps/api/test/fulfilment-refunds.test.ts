import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { bootApp, key, type TestKit } from './helpers.js';
import { RazorpayGateway, verifyRazorpayWebhook } from '../src/integrations/payments/razorpay.gateway.js';

let t: TestKit;
beforeAll(async () => {
  t = await bootApp();
});
afterAll(() => t.close());
beforeEach(() => t.reset());

async function approvedReturn(items: Array<{ orderNo: string; line: number; qty: number }>, method: 'PICKUP' | 'SELF_SHIP' = 'PICKUP') {
  const r = await t.createReturn(items, { method });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  if (r.body.status === 'PENDING_REVIEW') {
    const d = await t.get('support', `/admin/returns/${r.body.returnNo}`);
    await t.post('support', `/admin/returns/${r.body.returnNo}/approve`, {}, { 'If-Match': d.headers.etag });
  }
  return r.body.returnNo as string;
}

async function refundOf(returnNo: string) {
  return (await t.get('finance', `/admin/returns/${returnNo}`)).body.refund as { refundNo: string; status: string; amount: string } | null;
}

describe('Full loop: return → pickup → receipt → inspection → refund (US-04/05/06)', () => {
  it('ends COMPLETED with a confirmed refund, settled ledgers and emails', async () => {
    const returnNo = await approvedReturn([{ orderNo: 'ORD-10001', line: 2, qty: 1 }]);
    await t.pickUpAndReceive(returnNo);
    expect((await t.returnRow(returnNo)).status).toBe('RECEIVED');
    const inspected = await t.inspectAll(returnNo, 'PASS');
    expect(inspected.status).toBe('REFUND_PENDING');
    expect(inspected.items[0].refundAmount).toBe('1999.00');

    await t.drain(); // worker sends the refund to the (fake) provider
    const done = await t.get('asha', `/me/returns/${returnNo}`);
    expect(done.body.status).toBe('COMPLETED');
    expect(done.body.label).toBe('Refund issued');
    expect(done.body.refund).toMatchObject({ amount: '1999.00', status: 'SUCCESSFUL' });
    expect(done.body.timeline.map((x: { to: string }) => x.to)).toEqual([
      'REQUESTED', 'APPROVED', 'PICKUP_SCHEDULED', 'PICKED_UP', 'RECEIVED', 'INSPECTED', 'REFUND_PENDING', 'COMPLETED',
    ]);

    expect(await t.ledger('ORD-10001', 2)).toMatchObject({ active_return_qty: 0, returned_qty: 1, refunded_units: 1 });
    expect((await t.payments('ORD-10001'))[0]!.refunded_amount).toBe('1999.00');
    const sent = (await t.db.selectFrom('notifications').select('template').execute()).map((n) => n.template);
    expect(sent).toEqual(expect.arrayContaining(['return_received', 'refund_initiated', 'refund_successful']));
    expect((await t.get('admin', '/admin/audit/verify')).body.intact).toBe(true);
  });

  it('TC-WH-003: recording the same receipt twice never counts twice', async () => {
    const returnNo = await approvedReturn([{ orderNo: 'ORD-10001', line: 2, qty: 1 }]);
    await t.pickUpAndReceive(returnNo);
    const d = (await t.get('warehouse', `/admin/returns/${returnNo}`)).body;
    const again = await t.post('warehouse', `/admin/returns/${returnNo}/receipt`, { items: [{ returnItemId: d.items[0].id, quantityReceived: 1 }] }, { 'Idempotency-Key': key() });
    expect(again.status).toBe(409); // already RECEIVED
    expect(await t.db.selectFrom('receipts').select('return_item_id').execute()).toHaveLength(1);
  });

  it('TC-WH-009: short receipt refunds only what arrived and passed', async () => {
    const returnNo = await approvedReturn([{ orderNo: 'ORD-10003', line: 1, qty: 2 }]);
    const d = (await t.get('warehouse', `/admin/returns/${returnNo}`)).body;
    const received = await t.pickUpAndReceive(returnNo, { [d.items[0].id]: 1 });
    expect(received.timeline.at(-1).note).toMatch(/discrepancy/i);
    const inspected = await t.inspectAll(returnNo, 'PASS');
    expect(inspected.items[0].refundAmount).toBe('466.66');
    await t.drain();
    expect(await t.ledger('ORD-10003', 1)).toMatchObject({ active_return_qty: 0, returned_qty: 1 });
  });

  it('refuses a received quantity above the approved quantity', async () => {
    const returnNo = await approvedReturn([{ orderNo: 'ORD-10001', line: 2, qty: 1 }]);
    await t.drain();
    const d = (await t.get('warehouse', `/admin/returns/${returnNo}`)).body;
    await t.courierEvent(d.pickups[0].awb, 'PICKED_UP');
    const r = await t.post('warehouse', `/admin/returns/${returnNo}/receipt`, { items: [{ returnItemId: d.items[0].id, quantityReceived: 2 }] }, { 'Idempotency-Key': key() });
    expect(r.status).toBe(400);
  });

  it('TC-WH-007: inspection FAIL closes the return as SENT_BACK with no refund', async () => {
    const returnNo = await approvedReturn([{ orderNo: 'ORD-10001', line: 2, qty: 1 }]);
    await t.pickUpAndReceive(returnNo);
    const r = await t.inspectAll(returnNo, 'FAIL');
    expect(r.status).toBe('SENT_BACK');
    expect(r.refund).toBeNull();
    expect(await t.ledger('ORD-10001', 2)).toMatchObject({ active_return_qty: 0, returned_qty: 0 });
    expect((await t.payments('ORD-10001'))[0]!.refunded_amount).toBe('0.00');
  });

  it('inspection before receipt is refused', async () => {
    const returnNo = await approvedReturn([{ orderNo: 'ORD-10001', line: 2, qty: 1 }]);
    const d = (await t.get('warehouse', `/admin/returns/${returnNo}`)).body;
    const r = await t.post('warehouse', `/admin/returns/${returnNo}/inspection`, { items: [{ returnItemId: d.items[0].id, result: 'PASS', conditionCode: 'GOOD' }] }, { 'Idempotency-Key': key() });
    expect(r.status).toBe(409);
  });

  it('self-ship returns can be received straight from APPROVED', async () => {
    const returnNo = await approvedReturn([{ orderNo: 'ORD-10001', line: 2, qty: 1 }], 'SELF_SHIP');
    const d = (await t.get('warehouse', `/admin/returns/${returnNo}`)).body;
    const r = await t.post('warehouse', `/admin/returns/${returnNo}/receipt`, { items: [{ returnItemId: d.items[0].id, quantityReceived: 1 }] }, { 'Idempotency-Key': key() });
    expect(r.status).toBe(201);
    expect(r.body.status).toBe('RECEIVED');
  });
});

describe('Pickup failures (FR-RT-047)', () => {
  it('TC-PK-004: re-attempts twice, then cancels the return after the third failure', async () => {
    const returnNo = await approvedReturn([{ orderNo: 'ORD-10001', line: 2, qty: 1 }]);
    await t.drain();
    const awb = (await t.get('logistics', `/admin/returns/${returnNo}`)).body.pickups[0].awb;
    const base = Date.now();
    await t.courierEvent(awb, 'FAILED_ATTEMPT', { description: 'Customer not available', eventAt: new Date(base + 1000).toISOString() });
    expect((await t.returnRow(returnNo)).status).toBe('PICKUP_SCHEDULED'); // rescheduled
    await t.courierEvent(awb, 'FAILED_ATTEMPT', { description: 'Door locked', eventAt: new Date(base + 2000).toISOString() });
    expect((await t.returnRow(returnNo)).status).toBe('PICKUP_SCHEDULED');
    await t.courierEvent(awb, 'FAILED_ATTEMPT', { description: 'Address not found', eventAt: new Date(base + 3000).toISOString() });
    const ret = await t.get('asha', `/me/returns/${returnNo}`);
    expect(ret.body.status).toBe('CANCELLED');
    expect(ret.body.cancelReason).toMatch(/3 failed pickup attempts/);
    expect((await t.ledger('ORD-10001', 2)).active_return_qty).toBe(0);
    const templates = (await t.db.selectFrom('notifications').select('dedupe_key').where('template', '=', 'pickup_failed').execute()).map((n) => n.dedupe_key);
    expect(templates).toHaveLength(3);
  });
});

describe('Refund amounts and limits (FR-RF-021, FR-RF-038)', () => {
  it('TC-RF-013: three separate returns of a discounted 3-unit line refund 466.66 + 466.66 + 466.68 = 1,400.00', async () => {
    const amounts: string[] = [];
    for (let i = 0; i < 3; i++) {
      const returnNo = await approvedReturn([{ orderNo: 'ORD-10003', line: 1, qty: 1 }]);
      await t.pickUpAndReceive(returnNo);
      await t.inspectAll(returnNo, 'PASS');
      await t.drain();
      amounts.push((await refundOf(returnNo))!.amount);
    }
    expect(amounts).toEqual(['466.66', '466.66', '466.68']);
    expect((await t.payments('ORD-10003'))[0]!.refunded_amount).toBe('1400.00');
  });

  it('TC-RF-009: a ₹1,000 return paid ₹700 card + ₹300 wallet refunds to both', async () => {
    const returnNo = await approvedReturn([{ orderNo: 'ORD-10009', line: 1, qty: 1 }]);
    await t.pickUpAndReceive(returnNo);
    await t.inspectAll(returnNo);
    await t.drain();
    const refund = await t.get('finance', `/admin/refunds/${(await refundOf(returnNo))!.refundNo}`);
    expect(refund.body.status).toBe('SUCCESSFUL');
    expect(refund.body.attempts.map((a: { method: string; amount: string }) => `${a.method}:${a.amount}`).sort()).toEqual(['CARD:700.00', 'WALLET:300.00']);
    const p = await t.payments('ORD-10009');
    expect(p.map((x) => x.refunded_amount)).toEqual(['700.00', '300.00']);
  });

  it('the database refuses a refund above the amount paid', async () => {
    await expect(
      t.db.updateTable('order_payments').set({ refunded_amount: sql`captured_amount + 1` }).execute(),
    ).rejects.toThrow(/check constraint/);
  });

  it('the database refuses an over-return even if code were bypassed', async () => {
    const id = await t.itemId('ORD-10001', 2);
    await expect(
      t.db.updateTable('order_item_ledger').set({ active_return_qty: 2 }).where('order_item_id', '=', id).execute(),
    ).rejects.toThrow(/check constraint/);
  });
});

describe('Provider failures (US-06 AC3, TC-RF-004..012)', () => {
  async function toRefundPending(orderNo = 'ORD-10001', line = 2) {
    const returnNo = await approvedReturn([{ orderNo, line, qty: 1 }]);
    await t.pickUpAndReceive(returnNo);
    await t.inspectAll(returnNo);
    return returnNo;
  }
  const age = (refundNo: string) =>
    sql`update refund_attempts set sent_at = now() - interval '5 minutes' where refund_id = (select id from refunds where refund_no = ${refundNo})`.execute(t.db);

  it('timeout after the provider created it: UNKNOWN, then the reconciler confirms — paid once', async () => {
    const returnNo = await toRefundPending();
    await t.setPaymentMode('TIMEOUT_CREATED');
    await t.drain();
    const r = (await refundOf(returnNo))!;
    expect(r.status).toBe('UNKNOWN');
    expect((await t.get('asha', `/me/returns/${returnNo}`)).body.status).toBe('REFUND_PENDING');

    await t.setPaymentMode('SUCCESS');
    await age(r.refundNo);
    await t.jobs.handle('refund.reconcile', {});
    expect((await refundOf(returnNo))!.status).toBe('SUCCESSFUL');
    expect((await t.returnRow(returnNo)).status).toBe('COMPLETED');
    expect(await t.db.selectFrom('fake_provider_refunds').select('provider_refund_id').execute()).toHaveLength(1);
    expect((await t.payments('ORD-10001'))[0]!.refunded_amount).toBe('1999.00');
  });

  it('timeout where the provider never created it: resolved as FAILED, money released, retry succeeds once', async () => {
    const returnNo = await toRefundPending();
    await t.setPaymentMode('TIMEOUT_NOT_CREATED');
    await t.drain();
    const r = (await refundOf(returnNo))!;
    expect(r.status).toBe('UNKNOWN');
    expect((await t.payments('ORD-10001'))[0]!.refunded_amount).toBe('1999.00'); // still reserved

    await age(r.refundNo);
    const checked = await t.post('finance', `/admin/refunds/${r.refundNo}/check`);
    expect(checked.body.status).toBe('FAILED');
    expect(checked.body.attempts[0].error).toMatch(/no record/);
    expect((await t.payments('ORD-10001'))[0]!.refunded_amount).toBe('0.00'); // released

    await t.setPaymentMode('SUCCESS');
    const retried = await t.post('finance', `/admin/refunds/${r.refundNo}/retry`, {}, { 'Idempotency-Key': key() });
    expect(retried.status).toBe(201);
    expect(retried.body.status).toBe('PENDING');
    await t.drain();
    const final = await t.get('finance', `/admin/refunds/${r.refundNo}`);
    expect(final.body.status).toBe('SUCCESSFUL');
    expect(final.body.attempts.map((a: { attempt_no: number; status: string }) => `${a.attempt_no}:${a.status}`)).toEqual(['1:FAILED', '2:SUCCESSFUL']);
    expect(await t.db.selectFrom('fake_provider_refunds').select('provider_refund_id').execute()).toHaveLength(1);
    expect((await t.payments('ORD-10001'))[0]!.refunded_amount).toBe('1999.00');
  });

  it('TC-RF-012: a declined refund is FAILED and keeps its history; only FAILED refunds can be retried', async () => {
    const returnNo = await toRefundPending();
    await t.setPaymentMode('FAIL');
    await t.drain();
    const r = (await refundOf(returnNo))!;
    expect(r.status).toBe('FAILED');
    expect((await t.payments('ORD-10001'))[0]!.refunded_amount).toBe('0.00');
    await t.setPaymentMode('SUCCESS');
    await t.post('finance', `/admin/refunds/${r.refundNo}/retry`, {}, { 'Idempotency-Key': key() });
    await t.drain();
    const again = await t.post('finance', `/admin/refunds/${r.refundNo}/retry`, {}, { 'Idempotency-Key': key() });
    expect(again.status).toBe(409);
  });

  it('a pending provider refund completes when the reconciler asks', async () => {
    const returnNo = await toRefundPending();
    await t.setPaymentMode('PENDING');
    await t.drain();
    const r = (await refundOf(returnNo))!;
    expect(r.status).toBe('PROCESSING');
    await age(r.refundNo);
    await t.jobs.handle('refund.reconcile', {});
    expect((await refundOf(returnNo))!.status).toBe('SUCCESSFUL');
  });

  it('running the refund job twice (or concurrently) never sends twice', async () => {
    const returnNo = await toRefundPending();
    const r = (await refundOf(returnNo))!;
    const id = (await t.db.selectFrom('refunds').select('id').where('refund_no', '=', r.refundNo).executeTakeFirstOrThrow()).id;
    await Promise.all([t.jobs.handle('refund.process', { refundId: id }), t.jobs.handle('refund.process', { refundId: id }), t.jobs.handle('refund.process', { refundId: id })]);
    expect(await t.db.selectFrom('fake_provider_refunds').select('provider_refund_id').execute()).toHaveLength(1);
    await t.drain();
    expect((await refundOf(returnNo))!.status).toBe('SUCCESSFUL');
  });

  it('TC-RF-010: COD refunds wait for finance to record the bank transfer', async () => {
    const returnNo = await toRefundPending('ORD-10004', 1);
    await t.drain();
    const r = (await refundOf(returnNo))!;
    expect(r.status).toBe('PENDING_MANUAL');
    expect((await t.get('finance', '/admin/refunds?status=PENDING_MANUAL')).body.items.map((x: { refundNo: string }) => x.refundNo)).toEqual([r.refundNo]);
    const bad = await t.post('finance', `/admin/refunds/${r.refundNo}/manual-complete`, { reference: '' }, { 'Idempotency-Key': key() });
    expect(bad.status).toBe(400);
    expect((await t.post('support', `/admin/refunds/${r.refundNo}/manual-complete`, { reference: 'UTR123456' }, { 'Idempotency-Key': key() })).status).toBe(403);
    const ok = await t.post('finance', `/admin/refunds/${r.refundNo}/manual-complete`, { reference: 'UTR123456' }, { 'Idempotency-Key': key() });
    expect(ok.body).toMatchObject({ status: 'SUCCESSFUL', manualReference: 'UTR123456' });
    expect((await t.returnRow(returnNo)).status).toBe('COMPLETED');
  });
});

describe('Razorpay webhooks and adapter', () => {
  function sign(body: string) {
    return createHmac('sha256', 'whsec_test_secret').update(body).digest('hex');
  }

  it('rejects a webhook with a bad signature and stores nothing', async () => {
    const body = JSON.stringify({ event: 'refund.processed', payload: { refund: { entity: { id: 'rfnd_x', status: 'processed' } } } });
    const r = await t.http.post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', 'deadbeef').send(body);
    expect(r.status).toBe(401);
    expect(await t.db.selectFrom('webhook_events').select('id').execute()).toHaveLength(0);
  });

  it('TC-RF-014: refund.processed confirms an attempt; a duplicate is stored once and changes nothing', async () => {
    const returnNo = await approvedReturn([{ orderNo: 'ORD-10001', line: 2, qty: 1 }]);
    await t.pickUpAndReceive(returnNo);
    await t.inspectAll(returnNo);
    await t.setPaymentMode('PENDING');
    await t.drain();
    const attempt = await t.db.selectFrom('refund_attempts').select(['provider_refund_id', 'idempotency_key']).executeTakeFirstOrThrow();
    const body = JSON.stringify({ event: 'refund.processed', payload: { refund: { entity: { id: attempt.provider_refund_id, status: 'processed', receipt: attempt.idempotency_key, payment_id: 'x', amount: 199900 } } } });
    for (let i = 0; i < 2; i++) {
      const r = await t.http.post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', sign(body)).set('X-Razorpay-Event-Id', 'evt_1').send(body);
      expect(r.status).toBe(200);
      expect(r.body.duplicate).toBe(i === 1);
    }
    await t.drain();
    expect((await refundOf(returnNo))!.status).toBe('SUCCESSFUL');
    expect(await t.db.selectFrom('webhook_events').select('status').where('provider', '=', 'RAZORPAY').execute()).toEqual([{ status: 'PROCESSED' }]);
    expect((await t.db.selectFrom('notifications').select('id').where('template', '=', 'refund_successful').execute())).toHaveLength(1);
  });

  it('adapter maps Razorpay responses: processed, 4xx decline, 5xx and timeout as UNKNOWN', async () => {
    const reply = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });
    const args = { paymentId: 'pay_1', amountPaise: 199900n, idempotencyKey: 'REF-1-1-1', notes: {} };
    expect(await new RazorpayGateway('k', 's', reply(200, { id: 'rfnd_1', status: 'processed' }) as typeof fetch).refund(args)).toMatchObject({ outcome: 'SUCCESSFUL', providerRefundId: 'rfnd_1' });
    expect(await new RazorpayGateway('k', 's', reply(200, { id: 'rfnd_1', status: 'pending' }) as typeof fetch).refund(args)).toMatchObject({ outcome: 'PROCESSING' });
    expect(await new RazorpayGateway('k', 's', reply(400, { error: { description: 'The refund amount exceeds' } }) as typeof fetch).refund(args)).toMatchObject({ outcome: 'FAILED', error: 'The refund amount exceeds' });
    expect((await new RazorpayGateway('k', 's', reply(502, {}) as typeof fetch).refund(args)).outcome).toBe('UNKNOWN');
    const timeout = (async () => {
      throw new DOMException('timed out', 'TimeoutError');
    }) as typeof fetch;
    expect((await new RazorpayGateway('k', 's', timeout).refund(args)).outcome).toBe('UNKNOWN');
    // Lookup by our key (receipt) when there is no provider ID yet.
    const list = reply(200, { items: [{ id: 'rfnd_9', receipt: 'REF-1-1-1', status: 'processed' }] }) as typeof fetch;
    expect(await new RazorpayGateway('k', 's', list).findRefund({ paymentId: 'pay_1', idempotencyKey: 'REF-1-1-1', providerRefundId: null })).toMatchObject({ found: true, status: 'SUCCESSFUL', providerRefundId: 'rfnd_9' });
  });

  it('adapter sends the idempotency key and amount in paise', async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const spy = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify({ id: 'rfnd_1', status: 'processed' }), { status: 200 });
    }) as unknown as typeof fetch;
    await new RazorpayGateway('key', 'secret', spy).refund({ paymentId: 'pay_ABC', amountPaise: 46666n, idempotencyKey: 'REF-500001-1-1', notes: { refund_no: 'REF-500001' } });
    expect(seen!.url).toBe('https://api.razorpay.com/v1/payments/pay_ABC/refund');
    expect(JSON.parse(seen!.init.body as string)).toMatchObject({ amount: 46666, receipt: 'REF-500001-1-1' });
    expect((seen!.init.headers as Record<string, string>)['X-Refund-Idempotency']).toBe('REF-500001-1-1');
    expect(verifyRazorpayWebhook(Buffer.from('{}'), sign('{}'), 'whsec_test_secret')).toBe(true);
  });
});
