import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bootApp, key, PNG_1PX, type TestKit } from './helpers.js';

let t: TestKit;
beforeAll(async () => {
  t = await bootApp();
});
afterAll(() => t.close());
beforeEach(() => t.reset());

async function upload(user: 'asha' | 'ravi' = 'asha', buf = PNG_1PX, name = 'photo.png') {
  return t.http
    .post('/api/v1/me/uploads')
    .set('Authorization', `Bearer ${await t.token(user)}`)
    .attach('file', buf, name);
}

describe('Return eligibility (US-02 AC1–2)', () => {
  it('explains per item what can be returned and until when', async () => {
    const r = await t.get('asha', '/me/orders/ORD-10005/return-eligibility');
    expect(r.status).toBe(200);
    const [innerwear, cap, hoodie] = r.body.items;
    expect(innerwear).toMatchObject({ eligible: false, reason: 'CATEGORY_EXCLUDED' });
    expect(cap).toMatchObject({ eligible: false, reason: 'NOT_RETURNABLE' });
    expect(hoodie).toMatchObject({ eligible: true, returnableQty: 1 });
    expect(Date.parse(hoodie.deadline)).toBeGreaterThan(Date.now());
    expect(r.body.policy.windowDays).toBe(7);
  });

  it('marks expired windows and undelivered items', async () => {
    expect((await t.get('asha', '/me/orders/ORD-10006/return-eligibility')).body.items[0]).toMatchObject({ eligible: false, reason: 'WINDOW_EXPIRED' });
    const split = (await t.get('asha', '/me/orders/ORD-10002/return-eligibility')).body.items;
    expect(split[0].eligible).toBe(true);
    expect(split[2]).toMatchObject({ eligible: false, reason: 'NOT_DELIVERED' });
  });

  it('shows which addresses have courier pickup', async () => {
    const a = (await t.get('asha', '/me/orders/ORD-10001/return-eligibility')).body.addresses;
    expect(a.find((x: { pincode: string }) => x.pincode === '560038').pickupAvailable).toBe(true);
    expect(a.find((x: { pincode: string }) => x.pincode === '799001').pickupAvailable).toBe(false);
  });
});

describe('Create a return (US-02)', () => {
  it('TC-RT-001/019: a low-value return is auto-approved and a pickup is booked', async () => {
    const r = await t.createReturn([{ orderNo: 'ORD-10001', line: 2, qty: 1 }]);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: 'APPROVED', label: 'Approved', estimatedRefund: '1999.00', method: 'PICKUP' });
    expect(r.body.returnNo).toMatch(/^RMA-\d{6}$/);
    expect((await t.ledger('ORD-10001', 2)).active_return_qty).toBe(1);

    const ran = await t.drain();
    expect(ran).toContain('pickup.book');
    const after = await t.get('asha', `/me/returns/${r.body.returnNo}`);
    expect(after.body.status).toBe('PICKUP_SCHEDULED');
    expect(after.body.pickups[0]).toMatchObject({ status: 'SCHEDULED', provider: 'SIMULATOR', attempts: 1 });
    expect(after.body.pickups[0].awb).toMatch(/^SIMR/);
    const emails = await t.db.selectFrom('notifications').select(['template', 'status']).execute();
    expect(emails.map((e) => e.template).sort()).toEqual(['pickup_scheduled', 'return_approved', 'return_requested']);
    expect(emails.every((e) => e.status === 'SENT')).toBe(true);
  });

  it('TC-RT-020: a high-value return waits for review', async () => {
    const r = await t.createReturn([{ orderNo: 'ORD-10010', line: 1, qty: 1 }]);
    expect(r.body.status).toBe('PENDING_REVIEW');
    await t.drain();
    expect((await t.returnRow(r.body.returnNo)).status).toBe('PENDING_REVIEW'); // no pickup before approval
    expect(await t.db.selectFrom('pickups').select('id').execute()).toHaveLength(0);
  });

  it('TC-RT-003: refuses an item outside the window', async () => {
    const r = await t.createReturn([{ orderNo: 'ORD-10006', line: 1, qty: 1 }]);
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('RETURN_WINDOW_EXPIRED');
  });

  it('TC-RT-004: refuses non-returnable and excluded items', async () => {
    expect((await t.createReturn([{ orderNo: 'ORD-10005', line: 1, qty: 1 }])).body.error.code).toBe('ITEM_NOT_RETURNABLE');
    expect((await t.createReturn([{ orderNo: 'ORD-10005', line: 2, qty: 1 }])).body.error.code).toBe('ITEM_NOT_RETURNABLE');
    expect((await t.createReturn([{ orderNo: 'ORD-10002', line: 3, qty: 1 }])).body.error.code).toBe('ITEM_NOT_RETURNABLE');
  });

  it('TC-RT-006: refuses more units than delivered', async () => {
    const r = await t.createReturn([{ orderNo: 'ORD-10001', line: 1, qty: 3 }]);
    expect(r.status).toBe(409);
    expect(r.body.error).toMatchObject({ code: 'RETURN_QUANTITY_EXCEEDED', details: { returnableQty: 2 } });
  });

  it('TC-RT-005: two returns for the same last unit at the same moment — exactly one wins', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => t.createReturn([{ orderNo: 'ORD-10010', line: 1, qty: 1 }])));
    const codes = results.map((r) => r.status).sort();
    expect(codes.filter((c) => c === 201)).toHaveLength(1);
    expect(codes.filter((c) => c === 409)).toHaveLength(7);
    const l = await t.ledger('ORD-10010', 1);
    expect(l.active_return_qty).toBe(1);
    expect(await t.db.selectFrom('returns').select('id').execute()).toHaveLength(1);
  });

  it('partial quantities add up across returns until nothing is left', async () => {
    expect((await t.createReturn([{ orderNo: 'ORD-10001', line: 1, qty: 1 }])).status).toBe(201);
    expect((await t.createReturn([{ orderNo: 'ORD-10001', line: 1, qty: 1 }])).status).toBe(201);
    const third = await t.createReturn([{ orderNo: 'ORD-10001', line: 1, qty: 1 }]);
    expect(third.body.error.code).toBe('RETURN_QUANTITY_EXCEEDED');
    expect((await t.get('asha', '/me/orders/ORD-10001/return-eligibility')).body.items[0]).toMatchObject({ eligible: false, reason: 'NOTHING_LEFT_TO_RETURN' });
  });

  it('TC-RT-007: a damaged-item return needs a photo; with one it goes to review', async () => {
    const without = await t.createReturn([{ orderNo: 'ORD-10003', line: 1, qty: 1, reason: 'DAMAGED' }]);
    expect(without.status).toBe(422);
    expect(without.body.error.code).toBe('EVIDENCE_REQUIRED');

    const up = await upload();
    expect(up.status).toBe(201);
    const withPhoto = await t.createReturn([{ orderNo: 'ORD-10003', line: 1, qty: 1, reason: 'DAMAGED', evidence: [up.body.fileId] }]);
    expect(withPhoto.status).toBe(201);
    expect(withPhoto.body.status).toBe('PENDING_REVIEW');
    expect(withPhoto.body.items[0].evidence).toHaveLength(1);

    // Staff can open the photo; another customer cannot.
    const url = withPhoto.body.items[0].evidence[0].url.replace('/api/v1', '');
    const staff = await t.get('support', url);
    expect(staff.status).toBe(200);
    expect(staff.headers['content-type']).toBe('image/png');
    expect((await t.get('ravi', url)).status).toBe(404);
  });

  it('rejects photos that are not images, and photos owned by someone else', async () => {
    const exe = await upload('asha', Buffer.from('MZ fake executable'), 'evil.png');
    expect(exe.status).toBe(422);
    expect(exe.body.error.code).toBe('FILE_REJECTED');
    const ravis = await upload('ravi');
    const r = await t.createReturn([{ orderNo: 'ORD-10003', line: 1, qty: 1, reason: 'DAMAGED', evidence: [ravis.body.fileId] }]);
    expect(r.status).toBe(400);
  });

  it('rejects uploads over 5 MB', async () => {
    const big = Buffer.concat([PNG_1PX, Buffer.alloc(5 * 1024 * 1024 + 10)]);
    const r = await upload('asha', big);
    expect(r.status).toBe(413);
    expect(r.body.error.code).toBe('FILE_REJECTED');
  });

  it('TC-PK-003: refuses pickup at an unserviceable PIN, accepts self-ship there', async () => {
    const addresses = (await t.get('asha', '/me/addresses')).body;
    const tripura = addresses.find((a: { pincode: string }) => a.pincode === '799001').id;
    const pickup = await t.createReturn([{ orderNo: 'ORD-10001', line: 2, qty: 1 }], { pickupAddressId: tripura });
    expect(pickup.status).toBe(422);
    expect(pickup.body.error.code).toBe('PICKUP_NOT_SERVICEABLE');
    const self = await t.createReturn([{ orderNo: 'ORD-10001', line: 2, qty: 1 }], { method: 'SELF_SHIP' });
    expect(self.status).toBe(201);
    await t.drain();
    expect((await t.returnRow(self.body.returnNo)).status).toBe('APPROVED'); // no pickup for self-ship
  });

  it('TC-RT-012/024: same Idempotency-Key replays the result; a different body with it is refused', async () => {
    const k = key();
    const a = await t.createReturn([{ orderNo: 'ORD-10001', line: 1, qty: 1 }], { key: k });
    const b = await t.createReturn([{ orderNo: 'ORD-10001', line: 1, qty: 1 }], { key: k });
    expect(b.status).toBe(201);
    expect(b.body.returnNo).toBe(a.body.returnNo);
    expect(await t.db.selectFrom('returns').select('id').execute()).toHaveLength(1);
    const c = await t.createReturn([{ orderNo: 'ORD-10001', line: 1, qty: 2 }], { key: k });
    expect(c.status).toBe(422);
    expect(c.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('requires an Idempotency-Key', async () => {
    const id = await t.itemId('ORD-10001', 1);
    const r = await t.post('asha', '/me/returns', { orderNo: 'ORD-10001', method: 'PICKUP', items: [{ orderItemId: id, quantity: 1, reasonCode: 'SIZE_ISSUE' }] });
    expect(r.status).toBe(400);
  });

  it('a failed attempt releases the key so the corrected request can use it', async () => {
    const k = key();
    expect((await t.createReturn([{ orderNo: 'ORD-10003', line: 1, qty: 1, reason: 'DAMAGED' }], { key: k })).status).toBe(422);
    expect((await t.createReturn([{ orderNo: 'ORD-10003', line: 1, qty: 1, reason: 'SIZE_ISSUE' }], { key: k })).status).toBe(201);
  });

  it('validates the body with field-level errors', async () => {
    const r = await t.post('asha', '/me/returns', { orderNo: 'ORD-10001', method: 'BOAT', items: [] }, { 'Idempotency-Key': key() });
    expect(r.status).toBe(400);
    expect(Object.keys(r.body.error.details.fields)).toEqual(expect.arrayContaining(['method', 'items']));
  });
});

describe('Customer cancels a return (FR-RT-035)', () => {
  it('TC-RT-016/018: cancels a scheduled pickup and releases the quantity', async () => {
    const r = await t.createReturn([{ orderNo: 'ORD-10001', line: 2, qty: 1 }]);
    await t.drain();
    const before = await t.get('asha', `/me/returns/${r.body.returnNo}`);
    expect(before.body.canCancel).toBe(true);
    const c = await t.post('asha', `/me/returns/${r.body.returnNo}/cancel`, { reason: 'Kept it' }, { 'Idempotency-Key': key(), 'If-Match': before.headers.etag });
    expect(c.status).toBe(201);
    expect(c.body.status).toBe('CANCELLED');
    expect((await t.ledger('ORD-10001', 2)).active_return_qty).toBe(0);
    const ran = await t.drain();
    expect(ran).toContain('pickup.cancel');
    expect((await t.db.selectFrom('pickups').select('status').executeTakeFirstOrThrow()).status).toBe('CANCELLED');
    // Returnable again
    expect((await t.get('asha', '/me/orders/ORD-10001/return-eligibility')).body.items[1].returnableQty).toBe(1);
  });

  it('TC-RT-017: cannot cancel once the item is picked up', async () => {
    const r = await t.createReturn([{ orderNo: 'ORD-10001', line: 2, qty: 1 }]);
    await t.drain();
    const d = await t.get('admin', `/admin/returns/${r.body.returnNo}`);
    await t.courierEvent(d.body.pickups[0].awb, 'PICKED_UP');
    const c = await t.post('asha', `/me/returns/${r.body.returnNo}/cancel`, {}, { 'Idempotency-Key': key() });
    expect(c.status).toBe(409);
    expect(c.body.error.code).toBe('INVALID_STATE_TRANSITION');
  });

  it('refuses a cancel with a stale version', async () => {
    const r = await t.createReturn([{ orderNo: 'ORD-10010', line: 1, qty: 1 }]);
    const c = await t.post('asha', `/me/returns/${r.body.returnNo}/cancel`, {}, { 'Idempotency-Key': key(), 'If-Match': '"1"' });
    expect(c.status).toBe(412);
    expect(c.body.error.code).toBe('VERSION_CONFLICT');
  });
});

describe('Review (US-03)', () => {
  async function pending() {
    const r = await t.createReturn([{ orderNo: 'ORD-10001', line: 1, qty: 2 }, { orderNo: 'ORD-10001', line: 2, qty: 1 }]);
    expect(r.body.status).toBe('PENDING_REVIEW'); // 3,597 > 2,000
    const d = await t.get('support', `/admin/returns/${r.body.returnNo}`);
    return { returnNo: r.body.returnNo as string, etag: d.headers.etag as string, items: d.body.items as Array<{ id: string; quantityRequested: number }> };
  }

  it('the queue filters by status and search', async () => {
    const p = await pending();
    const q = await t.get('support', '/admin/returns?status=PENDING_REVIEW');
    expect(q.body.items.map((x: { returnNo: string }) => x.returnNo)).toEqual([p.returnNo]);
    expect((await t.get('support', '/admin/returns?q=ORD-10001')).body.items).toHaveLength(1);
    expect((await t.get('support', '/admin/returns?status=APPROVED')).body.items).toHaveLength(0);
  });

  it('approve needs If-Match; a stale version is refused (TC-SM-002)', async () => {
    const p = await pending();
    expect((await t.post('support', `/admin/returns/${p.returnNo}/approve`, {})).status).toBe(400);
    const stale = await t.post('support', `/admin/returns/${p.returnNo}/approve`, {}, { 'If-Match': '"999"' });
    expect(stale.status).toBe(412);
    const ok = await t.post('support', `/admin/returns/${p.returnNo}/approve`, { note: 'Looks fine' }, { 'If-Match': p.etag });
    expect(ok.status).toBe(201);
    expect(ok.body.status).toBe('APPROVED');
    // Approving again is an invalid transition (TC-SM-001 through the API)
    const again = await t.post('support', `/admin/returns/${p.returnNo}/approve`, {}, { 'If-Match': `"${ok.body.version}"` });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('INVALID_STATE_TRANSITION');
  });

  it('TC-RT-021: partial approval releases the unapproved units', async () => {
    const p = await pending();
    const tshirt = p.items.find((i) => i.quantityRequested === 2)!;
    const ok = await t.post('support', `/admin/returns/${p.returnNo}/approve`, { items: [{ returnItemId: tshirt.id, quantityApproved: 1 }] }, { 'If-Match': p.etag });
    expect(ok.status).toBe(201);
    expect(ok.body.items.find((i: { id: string }) => i.id === tshirt.id).quantityApproved).toBe(1);
    expect((await t.ledger('ORD-10001', 1)).active_return_qty).toBe(1);
    expect(ok.body.timeline.at(-1).note).toMatch(/Partially approved/);
  });

  it('rejection needs a reason and frees the quantity', async () => {
    const p = await pending();
    const noReason = await t.post('support', `/admin/returns/${p.returnNo}/reject`, { reasonCode: 'OTHER', comment: '' }, { 'If-Match': p.etag });
    expect(noReason.status).toBe(400);
    const r = await t.post('support', `/admin/returns/${p.returnNo}/reject`, { reasonCode: 'ITEM_USED', comment: 'Photos show the item was worn' }, { 'If-Match': p.etag });
    expect(r.status).toBe(201);
    expect(r.body.status).toBe('REJECTED');
    expect((await t.ledger('ORD-10001', 1)).active_return_qty).toBe(0);
    const mine = await t.get('asha', `/me/returns/${p.returnNo}`);
    expect(mine.body.timeline.at(-1)).toMatchObject({ label: 'Rejected', note: 'Photos show the item was worn' });
    expect(mine.body.rejectionReason).toBe('Photos show the item was worn'); // no internal codes for customers
    expect((await t.get('support', `/admin/returns/${p.returnNo}`)).body.rejectionReason).toBe('ITEM_USED: Photos show the item was worn');
    await t.drain();
    expect((await t.db.selectFrom('notifications').select('template').execute()).map((n) => n.template)).toContain('return_rejected');
  });

  it('the warehouse cannot approve', async () => {
    const p = await pending();
    expect((await t.post('warehouse', `/admin/returns/${p.returnNo}/approve`, {}, { 'If-Match': p.etag })).status).toBe(403);
  });

  it('every decision is in the audit log and the hash chain verifies', async () => {
    const p = await pending();
    await t.post('support', `/admin/returns/${p.returnNo}/approve`, {}, { 'If-Match': p.etag });
    const log = await t.get('admin', `/admin/audit?entityType=return&entityId=${p.returnNo}`);
    expect(log.body.map((a: { action: string }) => a.action)).toEqual(expect.arrayContaining(['return.requested', 'return.pending_review', 'return.approved']));
    expect((await t.get('admin', '/admin/audit/verify')).body).toEqual({ intact: true, brokenAtId: null });
  });
});
