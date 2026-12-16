import bcrypt from 'bcryptjs';
import { sql, type Kysely } from 'kysely';
import { deriveOrderStatus } from '../domain/order-status.js';
import { fromPaise, toPaise } from '../domain/money.js';
import type { Database } from './types.js';

/**
 * Demo and test fixtures (review doc §12 "seeded test data catalogue").
 * Every password is `Password@123`. Dates are relative to `now` so windows stay valid.
 */
export const SEED_PASSWORD = 'Password@123';

export const USERS = {
  asha: { email: 'asha@example.com', name: 'Asha Rao', role: 'CUSTOMER', phone: '9876500001' },
  ravi: { email: 'ravi@example.com', name: 'Ravi Kumar', role: 'CUSTOMER', phone: '9876500002' },
  support: { email: 'support@otr.local', name: 'Sana (Support)', role: 'SUPPORT', phone: null },
  warehouse: { email: 'warehouse@otr.local', name: 'Wasim (Warehouse)', role: 'WAREHOUSE', phone: null },
  logistics: { email: 'logistics@otr.local', name: 'Lata (Logistics)', role: 'LOGISTICS', phone: null },
  finance: { email: 'finance@otr.local', name: 'Farah (Finance)', role: 'FINANCE', phone: null },
  admin: { email: 'admin@otr.local', name: 'Arjun (Admin)', role: 'ADMIN', phone: null },
} as const;

type Line = { sku: string; name: string; category: string; price: string; qty: number; discount?: string; tax?: string; returnable?: boolean };
type Pay = { method: 'CARD' | 'UPI' | 'WALLET' | 'NETBANKING' | 'COD'; provider: 'FAKE' | 'COD' | 'RAZORPAY'; amount?: string; status?: 'CAPTURED' | 'PENDING' };
type Ship = { awb: string; lines: Array<[number, number]>; status: 'DELIVERED' | 'IN_TRANSIT' | 'CREATED'; deliveredDaysAgo?: number };
type OrderSpec = { no: string; customer: keyof typeof USERS; address: string; placedDaysAgo: number; lines: Line[]; shipping?: string; payments: Pay[]; shipments: Ship[] };

const DAY = 24 * 3600 * 1000;

export const ORDERS: OrderSpec[] = [
  {
    no: 'ORD-10001', customer: 'asha', address: 'home', placedDaysAgo: 5, shipping: '49.00',
    lines: [
      { sku: 'TSHIRT-BLU-M', name: 'Cotton T-shirt (Blue, M)', category: 'APPAREL', price: '799.00', qty: 2 },
      { sku: 'JEANS-32', name: 'Slim Denim Jeans (32)', category: 'APPAREL', price: '1999.00', qty: 1 },
    ],
    payments: [{ method: 'CARD', provider: 'FAKE' }],
    shipments: [{ awb: 'SIMO10001A', lines: [[1, 2], [2, 1]], status: 'DELIVERED', deliveredDaysAgo: 2 }],
  },
  {
    no: 'ORD-10002', customer: 'asha', address: 'home', placedDaysAgo: 4,
    lines: [
      { sku: 'SHOE-RUN-8', name: 'Running Shoes (UK 8)', category: 'FOOTWEAR', price: '2499.00', qty: 1 },
      { sku: 'SOCKS-SPORT', name: 'Sports Socks (pair)', category: 'APPAREL', price: '299.00', qty: 2 },
      { sku: 'BOTTLE-750', name: 'Steel Water Bottle 750 ml', category: 'ACCESSORIES', price: '599.00', qty: 1 },
    ],
    payments: [{ method: 'UPI', provider: 'FAKE' }],
    shipments: [
      { awb: 'SIMO10002A', lines: [[1, 1], [2, 2]], status: 'DELIVERED', deliveredDaysAgo: 1 },
      { awb: 'SIMO10002B', lines: [[3, 1]], status: 'IN_TRANSIT' },
    ],
  },
  {
    no: 'ORD-10003', customer: 'asha', address: 'home', placedDaysAgo: 6,
    lines: [{ sku: 'MUG-CER', name: 'Ceramic Mug', category: 'HOME', price: '500.00', qty: 3, discount: '100.00' }],
    payments: [{ method: 'CARD', provider: 'FAKE' }],
    shipments: [{ awb: 'SIMO10003A', lines: [[1, 3]], status: 'DELIVERED', deliveredDaysAgo: 3 }],
  },
  {
    no: 'ORD-10004', customer: 'asha', address: 'home', placedDaysAgo: 6,
    lines: [{ sku: 'SHEET-QN', name: 'Cotton Bedsheet (Queen)', category: 'HOME', price: '1299.00', qty: 1 }],
    payments: [{ method: 'COD', provider: 'COD' }],
    shipments: [{ awb: 'SIMO10004A', lines: [[1, 1]], status: 'DELIVERED', deliveredDaysAgo: 3 }],
  },
  {
    no: 'ORD-10005', customer: 'asha', address: 'home', placedDaysAgo: 4,
    lines: [
      { sku: 'INNER-3PK', name: 'Innerwear (3-pack)', category: 'INNERWEAR', price: '699.00', qty: 1 },
      { sku: 'CAP-CLEAR', name: 'Clearance Cap (final sale)', category: 'ACCESSORIES', price: '299.00', qty: 1, returnable: false },
      { sku: 'HOODIE-L', name: 'Fleece Hoodie (L)', category: 'APPAREL', price: '1499.00', qty: 1 },
    ],
    payments: [{ method: 'CARD', provider: 'FAKE' }],
    shipments: [{ awb: 'SIMO10005A', lines: [[1, 1], [2, 1], [3, 1]], status: 'DELIVERED', deliveredDaysAgo: 1 }],
  },
  {
    no: 'ORD-10006', customer: 'asha', address: 'home', placedDaysAgo: 14,
    lines: [{ sku: 'BAG-BACK', name: 'Travel Backpack', category: 'ACCESSORIES', price: '1799.00', qty: 1 }],
    payments: [{ method: 'CARD', provider: 'FAKE' }],
    shipments: [{ awb: 'SIMO10006A', lines: [[1, 1]], status: 'DELIVERED', deliveredDaysAgo: 10 }],
  },
  {
    no: 'ORD-10007', customer: 'asha', address: 'home', placedDaysAgo: 0, shipping: '49.00',
    lines: [
      { sku: 'LAMP-DESK', name: 'LED Desk Lamp', category: 'HOME', price: '899.00', qty: 1 },
      { sku: 'NOTE-SET', name: 'Notebook Set', category: 'STATIONERY', price: '249.00', qty: 2 },
    ],
    payments: [{ method: 'CARD', provider: 'FAKE' }],
    shipments: [],
  },
  {
    no: 'ORD-10008', customer: 'asha', address: 'home', placedDaysAgo: 0,
    lines: [{ sku: 'MOUSE-WL', name: 'Wireless Mouse', category: 'ELECTRONICS', price: '749.00', qty: 1 }],
    payments: [{ method: 'CARD', provider: 'FAKE', status: 'PENDING' }],
    shipments: [{ awb: 'SIMO10008A', lines: [[1, 1]], status: 'CREATED' }],
  },
  {
    no: 'ORD-10009', customer: 'asha', address: 'home', placedDaysAgo: 5,
    lines: [{ sku: 'HEADPHONE', name: 'Wired Headphones', category: 'ELECTRONICS', price: '1000.00', qty: 1 }],
    payments: [
      { method: 'CARD', provider: 'FAKE', amount: '700.00' },
      { method: 'WALLET', provider: 'FAKE', amount: '300.00' },
    ],
    shipments: [{ awb: 'SIMO10009A', lines: [[1, 1]], status: 'DELIVERED', deliveredDaysAgo: 2 }],
  },
  {
    no: 'ORD-10010', customer: 'asha', address: 'home', placedDaysAgo: 3,
    lines: [{ sku: 'BAG-LAPTOP', name: 'Leather Laptop Bag', category: 'ACCESSORIES', price: '4999.00', qty: 1 }],
    payments: [{ method: 'CARD', provider: 'FAKE' }],
    shipments: [{ awb: 'SIMO10010A', lines: [[1, 1]], status: 'DELIVERED', deliveredDaysAgo: 1 }],
  },
  {
    no: 'ORD-10011', customer: 'asha', address: 'home', placedDaysAgo: 2,
    lines: [{ sku: 'CLOCK-TBL', name: 'Wooden Table Clock', category: 'HOME', price: '1199.00', qty: 1 }],
    payments: [{ method: 'UPI', provider: 'FAKE' }],
    shipments: [{ awb: 'SIMO10011A', lines: [[1, 1]], status: 'IN_TRANSIT' }],
  },
  {
    no: 'ORD-20001', customer: 'ravi', address: 'ravi-home', placedDaysAgo: 5,
    lines: [{ sku: 'SHIRT-FRM-40', name: 'Formal Shirt (40)', category: 'APPAREL', price: '1299.00', qty: 1 }],
    payments: [{ method: 'CARD', provider: 'FAKE' }],
    shipments: [{ awb: 'SIMO20001A', lines: [[1, 1]], status: 'DELIVERED', deliveredDaysAgo: 2 }],
  },
];

/** Starter catalogue for the storefront. Staff add and edit products under Products. */
export const PRODUCTS = [
  { sku: 'TSHIRT-BLU-M', name: 'Cotton T-shirt (Blue, M)', description: 'Soft 180 GSM cotton, regular fit.', category_code: 'APPAREL', price: '799.00', stock: 40 },
  { sku: 'JEANS-32', name: 'Slim Denim Jeans (32)', description: 'Stretch denim, slim through the leg.', category_code: 'APPAREL', price: '1999.00', stock: 25 },
  { sku: 'MUG-CER', name: 'Ceramic Mug', description: '350 ml, dishwasher safe.', category_code: 'HOME', price: '499.00', stock: 60 },
  { sku: 'MOUSE-WL', name: 'Wireless Mouse', description: '2.4 GHz, 12-month battery life.', category_code: 'ELECTRONICS', price: '749.00', stock: 30 },
  { sku: 'HEADPHONE', name: 'Wired Headphones', description: 'Over-ear, 3.5 mm jack, inline mic.', category_code: 'ELECTRONICS', price: '1000.00', stock: 20 },
  { sku: 'BAG-LAPTOP', name: 'Leather Laptop Bag', description: 'Fits laptops up to 15.6 inches.', category_code: 'ACCESSORIES', price: '4999.00', stock: 8 },
  { sku: 'CLOCK-TBL', name: 'Wooden Table Clock', description: 'Silent sweep movement, sheesham wood.', category_code: 'HOME', price: '1199.00', stock: 15 },
  { sku: 'BOTTLE-750', name: 'Steel Water Bottle 750 ml', description: 'Double-wall, keeps drinks cold for 24 hours.', category_code: 'HOME', price: '599.00', stock: 50 },
  { sku: 'INNER-3PK', name: 'Cotton Innerwear (3-pack)', description: 'Not returnable once delivered, for hygiene reasons.', category_code: 'INNERWEAR', price: '699.00', stock: 35 },
  { sku: 'EARBUDS-LTD', name: 'Wireless Earbuds (limited stock)', description: 'Only a few left.', category_code: 'ELECTRONICS', price: '1.00', stock: 2 },
] as const;

const TABLES = [
  'products', 'rate_limits', 'return_notes', 'notifications', 'audit_logs', 'outbox_events', 'webhook_events', 'idempotency_keys', 'fake_provider_refunds',
  'refund_attempts', 'refunds', 'inspections', 'receipts', 'pickups', 'return_status_history', 'uploads', 'return_items',
  'returns', 'return_reasons', 'return_policies', 'tracking_events', 'shipment_items', 'shipments', 'cancellation_items',
  'cancellations', 'order_status_history', 'order_payments', 'order_item_ledger', 'order_items', 'orders',
  'app_settings', 'serviceable_pincodes', 'addresses', 'users',
];

/** Empties every business table and restarts the number sequences. */
export async function resetDatabase(db: Kysely<Database>) {
  await sql.raw(`TRUNCATE ${TABLES.join(', ')} RESTART IDENTITY CASCADE`).execute(db);
  for (const [seq, start] of [['return_no_seq', 100001], ['refund_no_seq', 500001], ['cancellation_no_seq', 700001], ['order_no_seq', 30001]] as const) {
    await sql.raw(`ALTER SEQUENCE ${seq} RESTART WITH ${start}`).execute(db);
  }
}

export async function seed(db: Kysely<Database>, now = new Date()) {
  const hash = await bcrypt.hash(SEED_PASSWORD, 10);
  const ids: Record<string, string> = {};
  for (const [key, u] of Object.entries(USERS)) {
    const row = await db.insertInto('users').values({ email: u.email, name: u.name, role: u.role, phone: u.phone, password_hash: hash }).returning('id').executeTakeFirstOrThrow();
    ids[key] = row.id;
  }

  const addr: Record<string, string> = {};
  const addrRows = [
    { key: 'home', user: 'asha', name: 'Asha Rao', line1: '42, 2nd Cross, Indiranagar', city: 'Bengaluru', state: 'Karnataka', pincode: '560038', phone: '9876500001', is_default: true },
    { key: 'asha-tripura', user: 'asha', name: 'Asha Rao', line1: 'House 7, Krishnanagar', city: 'Agartala', state: 'Tripura', pincode: '799001', phone: '9876500001', is_default: false },
    { key: 'ravi-home', user: 'ravi', name: 'Ravi Kumar', line1: 'Flat 1203, Lokhandwala', city: 'Mumbai', state: 'Maharashtra', pincode: '400053', phone: '9876500002', is_default: true },
  ];
  for (const a of addrRows) {
    const { key, user, ...rest } = a;
    const row = await db.insertInto('addresses').values({ ...rest, user_id: ids[user]! }).returning('id').executeTakeFirstOrThrow();
    addr[key] = row.id;
  }
  // Courier simulator: this PIN has no pickup service (TC-PK-003).
  await db.insertInto('serviceable_pincodes').values([{ pincode: '799001', pickup_available: false }, { pincode: '560038', pickup_available: true }]).execute();
  await db.insertInto('app_settings').values({ key: 'fake_payment_mode', value: 'SUCCESS' }).execute();

  await db
    .insertInto('return_policies')
    .values({
      version: 1,
      window_days: 7,
      day_type: 'CALENDAR',
      cutoff_inclusive: true,
      timezone: 'Asia/Kolkata',
      auto_approve_max_amount: '2000.00',
      manual_review_reasons: ['DAMAGED', 'WRONG_ITEM'],
      non_returnable_categories: ['INNERWEAR', 'PERISHABLE'],
      max_pickup_attempts: 3,
      is_active: true,
    })
    .execute();
  await db
    .insertInto('return_reasons')
    .values([
      { code: 'SIZE_ISSUE', label: 'Size or fit issue', evidence_required: false, sort_order: 1 },
      { code: 'CHANGED_MIND', label: 'Changed my mind', evidence_required: false, sort_order: 2 },
      { code: 'QUALITY_ISSUE', label: 'Quality not as expected', evidence_required: false, sort_order: 3 },
      { code: 'DAMAGED', label: 'Arrived damaged', evidence_required: true, sort_order: 4 },
      { code: 'WRONG_ITEM', label: 'Wrong item sent', evidence_required: true, sort_order: 5 },
    ])
    .execute();

  await db.insertInto('products').values(PRODUCTS.map((p) => ({ ...p }))).execute();

  for (const spec of ORDERS) await createOrder(db, spec, ids, addr, now);
  return { userIds: ids, addressIds: addr };
}

async function createOrder(db: Kysely<Database>, spec: OrderSpec, ids: Record<string, string>, addr: Record<string, string>, now: Date) {
  const placedAt = new Date(now.getTime() - spec.placedDaysAgo * DAY - 3 * 3600 * 1000);
  const lines = spec.lines.map((l, i) => {
    const gross = toPaise(l.price) * BigInt(l.qty);
    const total = gross - toPaise(l.discount ?? '0') + toPaise(l.tax ?? '0');
    return { ...l, lineNo: i + 1, total: fromPaise(total), gross };
  });
  const subtotal = lines.reduce((a, l) => a + l.gross, 0n);
  const discount = lines.reduce((a, l) => a + toPaise(l.discount ?? '0'), 0n);
  const tax = lines.reduce((a, l) => a + toPaise(l.tax ?? '0'), 0n);
  const shipping = toPaise(spec.shipping ?? '0');
  const grand = subtotal - discount + tax + shipping;

  await db.transaction().execute(async (tx) => {
    const order = await tx
      .insertInto('orders')
      .values({
        order_no: spec.no,
        customer_id: ids[spec.customer]!,
        status: 'PLACED',
        subtotal: fromPaise(subtotal),
        discount_total: fromPaise(discount),
        tax_total: fromPaise(tax),
        shipping_total: fromPaise(shipping),
        grand_total: fromPaise(grand),
        shipping_address_id: addr[spec.address]!,
        placed_at: placedAt,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    const itemIds: string[] = [];
    for (const l of lines) {
      const it = await tx
        .insertInto('order_items')
        .values({
          order_id: order.id,
          line_no: l.lineNo,
          sku: l.sku,
          product_name: l.name,
          category_code: l.category,
          is_returnable: l.returnable ?? true,
          unit_price: l.price,
          quantity: l.qty,
          discount_amount: l.discount ?? '0.00',
          tax_amount: l.tax ?? '0.00',
          line_total: l.total,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      itemIds.push(it.id);
    }

    for (const p of spec.payments) {
      const captured = p.status !== 'PENDING';
      await tx
        .insertInto('order_payments')
        .values({
          order_id: order.id,
          method: p.method,
          provider: p.provider,
          provider_payment_id: captured && p.provider === 'FAKE' ? `fake_pay_${spec.no}_${p.method}`.toLowerCase() : null,
          status: captured ? 'CAPTURED' : 'PENDING',
          captured_amount: captured ? (p.amount ?? fromPaise(grand)) : '0.00',
          captured_at: captured ? placedAt : null,
        })
        .execute();
    }

    const ledger = itemIds.map((id, i) => ({ order_item_id: id, ordered_qty: lines[i]!.qty, shipped_qty: 0, delivered_qty: 0 }));
    for (const s of spec.shipments) {
      const deliveredAt = s.status === 'DELIVERED' ? new Date(now.getTime() - (s.deliveredDaysAgo ?? 0) * DAY - 2 * 3600 * 1000) : null;
      const rank = { CREATED: 10, IN_TRANSIT: 40, DELIVERED: 90 }[s.status];
      const events: Array<[string, Date]> = [['CREATED', new Date(placedAt.getTime() + 2 * 3600 * 1000)]];
      if (s.status !== 'CREATED') {
        events.push(['PICKED_UP', new Date(placedAt.getTime() + 8 * 3600 * 1000)]);
        events.push(['IN_TRANSIT', new Date(placedAt.getTime() + 20 * 3600 * 1000)]);
      }
      if (deliveredAt) {
        events.push(['OUT_FOR_DELIVERY', new Date(deliveredAt.getTime() - 5 * 3600 * 1000)]);
        events.push(['DELIVERED', deliveredAt]);
      }
      const shipment = await tx
        .insertInto('shipments')
        .values({
          order_id: order.id,
          direction: 'OUTBOUND',
          carrier: 'SIMULATOR',
          awb: s.awb,
          status: s.status,
          status_rank: rank,
          eta: deliveredAt ?? new Date(now.getTime() + 2 * DAY),
          delivered_at: deliveredAt,
          last_event_at: events.at(-1)![1],
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      for (const [lineNo, qty] of s.lines) {
        await tx.insertInto('shipment_items').values({ shipment_id: shipment.id, order_item_id: itemIds[lineNo - 1]!, quantity: qty }).execute();
        const l = ledger[lineNo - 1]!;
        l.shipped_qty += qty;
        if (deliveredAt) l.delivered_qty += qty;
      }
      const LABEL: Record<string, string> = { CREATED: 'Shipment created', PICKED_UP: 'Picked up from seller', IN_TRANSIT: 'In transit', OUT_FOR_DELIVERY: 'Out for delivery', DELIVERED: 'Delivered' };
      await tx
        .insertInto('tracking_events')
        .values(
          events.map(([status, at]) => ({
            shipment_id: shipment.id,
            dedupe_key: `seed:${s.awb}:${status}`,
            provider_status: status,
            status,
            description: LABEL[status] ?? status,
            location: status === 'DELIVERED' || status === 'OUT_FOR_DELIVERY' ? 'Bengaluru' : 'Mumbai Hub',
            event_at: at,
          })),
        )
        .execute();
    }
    await tx.insertInto('order_item_ledger').values(ledger).execute();

    // History that matches the derived status.
    const paid = spec.payments.some((p) => p.status !== 'PENDING');
    const final = deriveOrderStatus(ledger.map((l) => ({ ordered: l.ordered_qty, shipped: l.shipped_qty, delivered: l.delivered_qty, cancelled: 0 })), paid);
    const path = ['PLACED'];
    if (paid) path.push('CONFIRMED');
    if (['PARTIALLY_SHIPPED', 'SHIPPED', 'PARTIALLY_DELIVERED', 'DELIVERED'].includes(final)) path.push(final.endsWith('DELIVERED') ? (final === 'DELIVERED' ? 'SHIPPED' : 'PARTIALLY_SHIPPED') : final);
    if (final.endsWith('DELIVERED')) path.push(final);
    if (!path.includes(final)) path.push(final);
    let at = placedAt.getTime();
    for (let i = 0; i < path.length; i++) {
      await tx.insertInto('order_status_history').values({ order_id: order.id, from_status: i === 0 ? null : path[i - 1]!, to_status: path[i]!, actor_id: null, at: new Date(at) }).execute();
      at += 6 * 3600 * 1000;
    }
    await tx.updateTable('orders').set({ status: final }).where('id', '=', order.id).execute();
  });
}
