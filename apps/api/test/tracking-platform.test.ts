import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { bootApp, key, type TestKit } from './helpers.js';

let t: TestKit;
beforeAll(async () => {
  t = await bootApp();
});
afterAll(() => t.close());
beforeEach(() => t.reset());

const shipment = async (awb: string) =>
  t.db.selectFrom('shipments').selectAll().where('awb', '=', awb).executeTakeFirstOrThrow();

describe('Tracking (US-01, FR-OT-008)', () => {
  it('TC-OT-015: a late IN_TRANSIT after DELIVERED stays in history but never moves the status back', async () => {
    const before = await shipment('SIMO10001A');
    await t.courierEvent('SIMO10001A', 'IN_TRANSIT', { eventAt: new Date(Date.parse(String(before.delivered_at)) - 3600_000).toISOString(), description: 'Late scan' });
    const s = await shipment('SIMO10001A');
    expect(s.status).toBe('DELIVERED');
    const detail = await t.get('asha', '/me/orders/ORD-10001');
    expect(detail.body.shipments[0].events.some((e: { description: string }) => e.description === 'Late scan')).toBe(true);
    expect(detail.body.status).toBe('DELIVERED');
  });

  it('TC-OT-016: the same event sent twice appears once', async () => {
    const eventAt = new Date().toISOString();
    const a = await t.courierEvent('SIMO10011A', 'OUT_FOR_DELIVERY', { eventId: 'evt-ofd-1', eventAt });
    const b = await t.courierEvent('SIMO10011A', 'OUT_FOR_DELIVERY', { eventId: 'evt-ofd-1', eventAt });
    expect(a.body.duplicate).toBe(false);
    expect(b.body.duplicate).toBe(true);
    const events = await t.db.selectFrom('tracking_events').select('id').where('status', '=', 'OUT_FOR_DELIVERY').where('shipment_id', '=', (await shipment('SIMO10011A')).id).execute();
    expect(events).toHaveLength(1);
    // Without a provider event ID, the synthetic key still dedupes.
    await t.courierEvent('SIMO10011A', 'IN_TRANSIT', { eventAt: '2026-01-01T10:00:00.000Z', description: 'x' });
    await t.courierEvent('SIMO10011A', 'IN_TRANSIT', { eventAt: '2026-01-01T10:00:00.000Z', description: 'x' });
    const transit = await t.db.selectFrom('tracking_events').select('id').where('dedupe_key', 'not like', 'seed:%').where('status', '=', 'IN_TRANSIT').execute();
    expect(transit).toHaveLength(1);
  });

  it('delivery updates the ledger, the order status and makes the item returnable', async () => {
    expect((await t.get('asha', '/me/orders/ORD-10002/return-eligibility')).body.items[2].eligible).toBe(false);
    await t.courierEvent('SIMO10002B', 'OUT_FOR_DELIVERY');
    await t.courierEvent('SIMO10002B', 'DELIVERED');
    const o = await t.get('asha', '/me/orders/ORD-10002');
    expect(o.body.status).toBe('DELIVERED');
    expect(o.body.timeline.at(-1)).toMatchObject({ from: 'PARTIALLY_DELIVERED', to: 'DELIVERED' });
    expect((await t.ledger('ORD-10002', 3)).delivered_qty).toBe(1);
    expect((await t.get('asha', '/me/orders/ORD-10002/return-eligibility')).body.items[2]).toMatchObject({ eligible: true, returnableQty: 1 });
    const emails = (await t.db.selectFrom('notifications').select('template').execute()).map((n) => n.template).sort();
    expect(emails).toEqual(['shipment_delivered', 'shipment_out_for_delivery']);
  });

  it('a delivered event repeated never counts delivered units twice', async () => {
    await t.courierEvent('SIMO10011A', 'DELIVERED', { eventId: 'd1' });
    await t.courierEvent('SIMO10011A', 'DELIVERED', { eventId: 'd2', eventAt: new Date(Date.now() + 1000).toISOString() });
    expect((await t.ledger('ORD-10011', 1)).delivered_qty).toBe(1);
  });

  it('a delay shows as an exception next to the status, then clears when the parcel moves on', async () => {
    await t.courierEvent('SIMO10011A', 'DELAYED', { description: 'Weather', eventAt: new Date(Date.now() - 1000).toISOString() });
    let o = await t.get('asha', '/me/orders/ORD-10011');
    expect(o.body.shipments[0]).toMatchObject({ status: 'IN_TRANSIT', exceptionStatus: 'DELAYED' });
    await t.courierEvent('SIMO10011A', 'OUT_FOR_DELIVERY');
    o = await t.get('asha', '/me/orders/ORD-10011');
    expect(o.body.shipments[0]).toMatchObject({ status: 'OUT_FOR_DELIVERY', exceptionStatus: null });
  });

  it('simulator refuses unknown AWBs and is staff-only', async () => {
    expect((await t.post('logistics', '/admin/simulator/courier-events', { awb: 'NOPE', status: 'DELIVERED' })).status).toBe(404);
    expect((await t.post('asha', '/admin/simulator/courier-events', { awb: 'SIMO10011A', status: 'DELIVERED' })).status).toBe(403);
    expect((await t.post('warehouse', '/admin/simulator/courier-events', { awb: 'SIMO10011A', status: 'DELIVERED' })).status).toBe(403);
  });
});

describe('Signed courier webhooks', () => {
  function signed(body: object, secret = 'dev-simulator-secret', ts = Date.now()) {
    const raw = JSON.stringify(body);
    const sig = createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex');
    return t.http.post('/api/v1/webhooks/courier/simulator').set('Content-Type', 'application/json').set('X-Timestamp', String(ts)).set('X-Signature', sig).send(raw);
  }

  it('accepts a correctly signed event and processes it in the background', async () => {
    const r = await signed({ awb: 'SIMO10011A', status: 'OUT_FOR_DELIVERY', eventId: 'wh-1' });
    expect(r.status).toBe(200);
    expect((await shipment('SIMO10011A')).status).toBe('IN_TRANSIT'); // not yet: processing is async
    await t.drain();
    expect((await shipment('SIMO10011A')).status).toBe('OUT_FOR_DELIVERY');
  });

  it('rejects a wrong signature, a replayed old timestamp, and stores nothing', async () => {
    expect((await signed({ awb: 'SIMO10011A', status: 'DELIVERED' }, 'wrong')).status).toBe(401);
    expect((await signed({ awb: 'SIMO10011A', status: 'DELIVERED' }, 'dev-simulator-secret', Date.now() - 10 * 60_000)).status).toBe(401);
    expect(await t.db.selectFrom('webhook_events').select('id').execute()).toHaveLength(0);
  });

  it('Shiprocket webhook needs the configured token', async () => {
    const r = await t.http.post('/api/v1/webhooks/courier/shiprocket').set('x-api-key', 'nope').send({ awb: 'X', current_status: 'DELIVERED' });
    expect(r.status).toBe(401);
  });

  it('an event for an unknown AWB is stored and marked IGNORED', async () => {
    await signed({ awb: 'UNKNOWN-AWB', status: 'DELIVERED', eventId: 'wh-x' });
    await t.drain();
    expect((await t.db.selectFrom('webhook_events').select('status').executeTakeFirstOrThrow()).status).toBe('IGNORED');
  });
});

describe('Platform guarantees', () => {
  it('TC-AU-001: editing any audit row breaks the hash chain at that row', async () => {
    await t.createReturn([{ orderNo: 'ORD-10001', line: 2, qty: 1 }]);
    expect((await t.get('admin', '/admin/audit/verify')).body.intact).toBe(true);
    const victim = await t.db.selectFrom('audit_logs').select('id').orderBy('id').limit(1).executeTakeFirstOrThrow();
    await sql`update audit_logs set reason = 'edited' where id = ${victim.id}`.execute(t.db);
    expect((await t.get('admin', '/admin/audit/verify')).body).toEqual({ intact: false, brokenAtId: victim.id });
  });

  it('outbox relay publishes each event once, keeps failed ones for retry', async () => {
    await t.createReturn([{ orderNo: 'ORD-10001', line: 2, qty: 1 }]);
    const published: string[] = [];
    let fail = true;
    const publish = async (queue: string) => {
      if (queue === 'pickup.book' && fail) throw new Error('queue down');
      published.push(queue);
    };
    await t.jobs.relayBatch(publish);
    const stuck = await t.db.selectFrom('outbox_events').select(['event_type', 'attempts', 'last_error']).where('published_at', 'is', null).execute();
    expect(stuck).toEqual([{ event_type: 'ReturnApproved', attempts: 1, last_error: 'queue down' }]);
    fail = false;
    await t.jobs.relayBatch(publish);
    expect(await t.db.selectFrom('outbox_events').select('id').where('published_at', 'is', null).execute()).toHaveLength(0);
    expect(published.filter((q) => q === 'pickup.book')).toHaveLength(1);
  });

  it('emails are sent once per event even if the job runs twice', async () => {
    const r = await t.createReturn([{ orderNo: 'ORD-10001', line: 2, qty: 1 }]);
    await t.drain();
    await t.jobs.handle('notify.email', { template: 'return_requested', userId: (await t.returnRow(r.body.returnNo)).customer_id, data: { returnNo: r.body.returnNo }, dedupeKey: `return_requested:${r.body.returnNo}` });
    expect(await t.db.selectFrom('notifications').select('id').where('template', '=', 'return_requested').execute()).toHaveLength(1);
  });

  it('expired idempotency keys are purged by housekeeping', async () => {
    await t.createReturn([{ orderNo: 'ORD-10001', line: 2, qty: 1 }], { key: key() });
    await sql`update idempotency_keys set created_at = now() - interval '2 days'`.execute(t.db);
    await t.jobs.handle('housekeeping', {});
    expect(await t.db.selectFrom('idempotency_keys').select('key').execute()).toHaveLength(0);
  });

  it('payment simulator modes are validated and audited', async () => {
    expect((await t.put('admin', '/admin/simulator/payment-mode', { mode: 'EXPLODE' })).status).toBe(400);
    expect((await t.put('admin', '/admin/simulator/payment-mode', { mode: 'FAIL' })).status).toBe(200);
    expect((await t.get('admin', '/admin/simulator/payment-mode')).body.mode).toBe('FAIL');
    expect((await t.get('admin', '/admin/audit?entityType=setting')).body[0].action).toBe('simulator.payment_mode');
  });

  it('demo checkout (fake provider) captures a pending order so it can later be refunded', async () => {
    const before = await t.get('asha', '/me/orders/ORD-10008');
    expect(before.body.payment.pendingPayment).toBe(true);
    const r = await t.post('asha', '/me/orders/ORD-10008/pay');
    expect(r.body).toEqual({ provider: 'FAKE', paid: true });
    expect((await t.payments('ORD-10008'))[0]!.captured_amount).toBe('749.00');
    expect((await t.post('asha', '/me/orders/ORD-10008/pay')).status).toBe(409);
    expect((await t.post('ravi', '/me/orders/ORD-10008/pay')).status).toBe(404);
  });

  it('an order with no captured payment cannot be returned for a refund', async () => {
    await t.courierEvent('SIMO10008A', 'DELIVERED');
    const r = await t.createReturn([{ orderNo: 'ORD-10008', line: 1, qty: 1 }]);
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('PAYMENT_NOT_CAPTURED');
  });
});
