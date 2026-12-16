import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PaymentGateway, RefundLookup, RefundResult } from './payment-gateway.js';

const BASE = 'https://api.razorpay.com/v1';
const TIMEOUT_MS = 10_000;

type RzpRefund = { id: string; payment_id: string; amount: number; status: string; receipt?: string | null };

/** Razorpay test/live adapter. Keys come from env; nothing here is logged. */
export class RazorpayGateway implements PaymentGateway {
  readonly provider = 'RAZORPAY' as const;
  constructor(
    private readonly keyId: string,
    private readonly keySecret: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown, extraHeaders: Record<string, string> = {}) {
    const res = await this.fetchImpl(`${BASE}${path}`, {
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64')}`,
        'Content-Type': 'application/json',
        ...extraHeaders,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json = (await res.json().catch(() => ({}))) as T & { error?: { description?: string; code?: string } };
    return { status: res.status, json };
  }

  async refund(input: { paymentId: string; amountPaise: bigint; idempotencyKey: string; notes: Record<string, string> }): Promise<RefundResult> {
    try {
      const { status, json } = await this.call<RzpRefund>(
        'POST',
        `/payments/${encodeURIComponent(input.paymentId)}/refund`,
        { amount: Number(input.amountPaise), speed: 'normal', receipt: input.idempotencyKey, notes: input.notes },
        { 'X-Refund-Idempotency': input.idempotencyKey },
      );
      if (status >= 500) return { outcome: 'UNKNOWN', error: `Razorpay ${status}` };
      if (status >= 400) {
        return { outcome: 'FAILED', error: json.error?.description ?? `Razorpay rejected the refund (${status})`, raw: json };
      }
      return mapRefund(json);
    } catch (err) {
      return { outcome: 'UNKNOWN', error: `Razorpay unreachable: ${(err as Error).name}` };
    }
  }

  async findRefund(input: { paymentId: string; idempotencyKey: string; providerRefundId: string | null }): Promise<RefundLookup> {
    if (input.providerRefundId) {
      const { status, json } = await this.call<RzpRefund>('GET', `/refunds/${encodeURIComponent(input.providerRefundId)}`);
      if (status === 404) return { found: false };
      if (status >= 400) throw new Error(`Razorpay lookup failed (${status})`);
      return lookup(json);
    }
    const { status, json } = await this.call<{ items: RzpRefund[] }>(
      'GET',
      `/payments/${encodeURIComponent(input.paymentId)}/refunds?count=100`,
    );
    if (status >= 400) throw new Error(`Razorpay lookup failed (${status})`);
    const match = json.items?.find((r) => r.receipt === input.idempotencyKey);
    return match ? lookup(match) : { found: false };
  }

  // ───── Demo checkout support (dev "pay for demo order" page) ─────
  async createOrder(amountPaise: bigint, receipt: string) {
    const { status, json } = await this.call<{ id: string }>('POST', '/orders', {
      amount: Number(amountPaise),
      currency: 'INR',
      receipt,
    });
    if (status >= 400) throw new Error(json.error?.description ?? `Razorpay order failed (${status})`);
    return json.id;
  }

  /** Payments made against one of our Razorpay orders: used to recover a payment whose browser tab was closed. */
  async orderPayments(orderId: string) {
    const { status, json } = await this.call<{ items?: Array<{ id: string; status: string; amount: number; method: string }> }>('GET', `/orders/${encodeURIComponent(orderId)}/payments`);
    if (status >= 400) throw new Error(`Razorpay order lookup failed (${status})`);
    return json.items ?? [];
  }

  async fetchPayment(paymentId: string) {
    const { status, json } = await this.call<{ id: string; status: string; amount: number; method: string; order_id: string }>(
      'GET',
      `/payments/${encodeURIComponent(paymentId)}`,
    );
    if (status >= 400) throw new Error(`Razorpay payment lookup failed (${status})`);
    return json;
  }

  async capture(paymentId: string, amountPaise: bigint) {
    const { status, json } = await this.call<{ status: string }>('POST', `/payments/${encodeURIComponent(paymentId)}/capture`, {
      amount: Number(amountPaise),
      currency: 'INR',
    });
    if (status >= 400) throw new Error(json.error?.description ?? `Razorpay capture failed (${status})`);
    return json.status;
  }

  /** Checkout success signature: HMAC_SHA256(order_id + "|" + payment_id, key_secret). */
  verifyCheckoutSignature(orderId: string, paymentId: string, signature: string): boolean {
    return safeEqualHex(createHmac('sha256', this.keySecret).update(`${orderId}|${paymentId}`).digest('hex'), signature);
  }
}

/** Webhook signature: HMAC_SHA256(raw body, webhook secret) in X-Razorpay-Signature. */
export function verifyRazorpayWebhook(rawBody: Buffer, signature: string | undefined, secret: string): boolean {
  if (!signature) return false;
  return safeEqualHex(createHmac('sha256', secret).update(rawBody).digest('hex'), signature);
}

function safeEqualHex(expected: string, given: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function mapRazorpayStatus(s: string): 'SUCCESSFUL' | 'PROCESSING' | 'FAILED' {
  if (s === 'processed') return 'SUCCESSFUL';
  if (s === 'failed') return 'FAILED';
  return 'PROCESSING'; // created / pending
}

function mapRefund(r: RzpRefund): RefundResult {
  const s = mapRazorpayStatus(r.status);
  if (s === 'FAILED') return { outcome: 'FAILED', error: 'Razorpay marked the refund as failed', raw: r };
  return { outcome: s, providerRefundId: r.id, raw: r };
}

function lookup(r: RzpRefund): RefundLookup {
  return { found: true, status: mapRazorpayStatus(r.status), providerRefundId: r.id, raw: r };
}
