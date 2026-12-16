import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { Kysely } from 'kysely';
import { createApp } from '../src/main.js';
import { DB } from '../src/common/tokens.js';
import type { Database } from '../src/db/types.js';
import { resetDatabase, seed, SEED_PASSWORD, USERS } from '../src/db/seed-data.js';
import { JobsService } from '../src/modules/jobs/jobs.service.js';

export type UserKey = keyof typeof USERS;

/** Boots the real HTTP app against the test database. */
export async function bootApp() {
  const app = await createApp({ logger: false });
  await app.init();
  return new TestKit(app);
}

export class TestKit {
  readonly db: Kysely<Database>;
  readonly jobs: JobsService;
  private tokens = new Map<UserKey, string>();

  constructor(readonly app: INestApplication) {
    this.db = app.get(DB);
    this.jobs = app.get(JobsService);
  }

  get http() {
    return request(this.app.getHttpServer());
  }

  async reset(now = new Date()) {
    await resetDatabase(this.db);
    await seed(this.db, now);
    this.tokens.clear(); // resetDatabase also clears the rate-limit counters
  }

  async token(user: UserKey) {
    const cached = this.tokens.get(user);
    if (cached) return cached;
    const res = await this.http.post('/api/v1/auth/login').send({ email: USERS[user].email, password: SEED_PASSWORD });
    if (res.status !== 200) throw new Error(`login failed for ${user}: ${res.status} ${JSON.stringify(res.body)}`);
    this.tokens.set(user, res.body.token);
    return res.body.token as string;
  }

  async get(user: UserKey, path: string) {
    return this.http.get(`/api/v1${path}`).set('Authorization', `Bearer ${await this.token(user)}`);
  }

  async post(user: UserKey, path: string, body: unknown = {}, headers: Record<string, string> = {}) {
    const req = this.http.post(`/api/v1${path}`).set('Authorization', `Bearer ${await this.token(user)}`);
    for (const [k, v] of Object.entries(headers)) req.set(k, v);
    return req.send(body as object);
  }

  async put(user: UserKey, path: string, body: unknown = {}) {
    return this.http.put(`/api/v1${path}`).set('Authorization', `Bearer ${await this.token(user)}`).send(body as object);
  }

  /** Runs all queued background work (outbox → handlers) like the worker would. */
  async drain() {
    const r = await this.jobs.drainOutbox();
    if (r.errors.length) throw new Error(`Background job errors: ${JSON.stringify(r.errors)}`);
    return r.ran;
  }

  async itemId(orderNo: string, lineNo: number) {
    const row = await this.db
      .selectFrom('order_items as i')
      .innerJoin('orders as o', 'o.id', 'i.order_id')
      .select('i.id')
      .where('o.order_no', '=', orderNo)
      .where('i.line_no', '=', lineNo)
      .executeTakeFirstOrThrow();
    return row.id;
  }

  async ledger(orderNo: string, lineNo: number) {
    const id = await this.itemId(orderNo, lineNo);
    return this.db.selectFrom('order_item_ledger').selectAll().where('order_item_id', '=', id).executeTakeFirstOrThrow();
  }

  async payments(orderNo: string) {
    return this.db
      .selectFrom('order_payments as p')
      .innerJoin('orders as o', 'o.id', 'p.order_id')
      .select(['p.method', 'p.captured_amount', 'p.refunded_amount', 'p.provider_payment_id'])
      .where('o.order_no', '=', orderNo)
      .orderBy('p.method')
      .execute();
  }

  async setPaymentMode(mode: string) {
    const r = await this.put('admin', '/admin/simulator/payment-mode', { mode });
    if (r.status !== 200) throw new Error(`payment mode: ${r.status}`);
  }

  /** Creates a return as Asha and returns the response. */
  async createReturn(
    items: Array<{ orderNo: string; line: number; qty: number; reason?: string; evidence?: string[] }>,
    opts: { method?: 'PICKUP' | 'SELF_SHIP'; key?: string; user?: UserKey; pickupAddressId?: string } = {},
  ) {
    const orderNo = items[0]!.orderNo;
    const body = {
      orderNo,
      method: opts.method ?? 'PICKUP',
      ...(opts.pickupAddressId ? { pickupAddressId: opts.pickupAddressId } : {}),
      items: await Promise.all(
        items.map(async (i) => ({
          orderItemId: await this.itemId(i.orderNo, i.line),
          quantity: i.qty,
          reasonCode: i.reason ?? 'SIZE_ISSUE',
          evidenceFileIds: i.evidence ?? [],
        })),
      ),
    };
    return this.post(opts.user ?? 'asha', '/me/returns', body, { 'Idempotency-Key': opts.key ?? key() });
  }

  async courierEvent(awb: string, status: string, extra: { eventAt?: string; eventId?: string; description?: string } = {}) {
    const r = await this.post('logistics', '/admin/simulator/courier-events', { awb, status, ...extra });
    if (r.status !== 201 && r.status !== 200) throw new Error(`courier event ${status}: ${r.status} ${JSON.stringify(r.body)}`);
    await this.drain();
    return r;
  }

  async returnRow(returnNo: string) {
    return this.db.selectFrom('returns').selectAll().where('return_no', '=', returnNo).executeTakeFirstOrThrow();
  }

  /** Takes an approved PICKUP return through pickup and receipt (all units). */
  async pickUpAndReceive(returnNo: string, received?: Record<string, number>) {
    await this.drain();
    const detail = (await this.get('admin', `/admin/returns/${returnNo}`)).body;
    const awb = detail.pickups[0].awb as string;
    await this.courierEvent(awb, 'PICKED_UP');
    const items = detail.items.map((i: { id: string; quantityApproved: number }) => ({
      returnItemId: i.id,
      quantityReceived: received?.[i.id] ?? i.quantityApproved,
    }));
    const r = await this.post('warehouse', `/admin/returns/${returnNo}/receipt`, { items }, { 'Idempotency-Key': key() });
    if (r.status !== 201) throw new Error(`receipt: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  }

  async inspectAll(returnNo: string, result: 'PASS' | 'FAIL' = 'PASS') {
    const detail = (await this.get('admin', `/admin/returns/${returnNo}`)).body;
    const items = detail.items.map((i: { id: string }) => ({ returnItemId: i.id, result, conditionCode: result === 'PASS' ? 'GOOD' : 'USED' }));
    const r = await this.post('warehouse', `/admin/returns/${returnNo}/inspection`, { items }, { 'Idempotency-Key': key() });
    if (r.status !== 201) throw new Error(`inspection: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  }

  close() {
    return this.app.close();
  }
}

export function key() {
  return `test-${randomUUID()}`;
}

/** A tiny valid PNG (1×1). */
export const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
