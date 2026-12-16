import { randomBytes } from 'node:crypto';
import type { Db } from '../../common/db-helpers.js';
import type { PaymentGateway, RefundLookup, RefundResult } from './payment-gateway.js';

/**
 * Stand-in payment provider for development and testing. Behaves like a real provider:
 * idempotent on the key, keeps its own records, and can be told to fail or time out
 * (setting `fake_payment_mode`) so testers can exercise every refund path.
 */
export const FAKE_MODES = ['SUCCESS', 'PENDING', 'FAIL', 'TIMEOUT_CREATED', 'TIMEOUT_NOT_CREATED'] as const;
export type FakeMode = (typeof FAKE_MODES)[number];

export class FakeGateway implements PaymentGateway {
  readonly provider = 'FAKE' as const;
  constructor(private readonly db: Db) {}

  async mode(): Promise<FakeMode> {
    const row = await this.db.selectFrom('app_settings').select('value').where('key', '=', 'fake_payment_mode').executeTakeFirst();
    return (FAKE_MODES as readonly string[]).includes(row?.value ?? '') ? (row!.value as FakeMode) : 'SUCCESS';
  }

  async refund(input: { paymentId: string; amountPaise: bigint; idempotencyKey: string }): Promise<RefundResult> {
    const existing = await this.byKey(input.idempotencyKey);
    if (existing) return toResult(existing);

    const mode = await this.mode();
    if (mode === 'FAIL') return { outcome: 'FAILED', error: 'Fake provider declined the refund', raw: { mode } };
    if (mode === 'TIMEOUT_NOT_CREATED') return { outcome: 'UNKNOWN', error: 'Fake provider timed out (refund not created)' };

    const status = mode === 'PENDING' ? 'pending' : 'processed';
    const record = {
      provider_refund_id: `fake_rfnd_${randomBytes(7).toString('hex')}`,
      payment_id: input.paymentId,
      idempotency_key: input.idempotencyKey,
      amount_paise: input.amountPaise.toString(),
      status,
    };
    await this.db.insertInto('fake_provider_refunds').values(record).onConflict((oc) => oc.column('idempotency_key').doNothing()).execute();
    const saved = (await this.byKey(input.idempotencyKey))!;
    if (mode === 'TIMEOUT_CREATED') return { outcome: 'UNKNOWN', error: 'Fake provider timed out (refund was created)' };
    return toResult(saved);
  }

  async findRefund(input: { idempotencyKey: string; providerRefundId: string | null }): Promise<RefundLookup> {
    const row = input.providerRefundId
      ? await this.db.selectFrom('fake_provider_refunds').selectAll().where('provider_refund_id', '=', input.providerRefundId).executeTakeFirst()
      : await this.byKey(input.idempotencyKey);
    if (!row) return { found: false };
    // A pending refund completes the next time anyone asks (simulates the provider settling it).
    if (row.status === 'pending') {
      await this.db.updateTable('fake_provider_refunds').set({ status: 'processed' }).where('provider_refund_id', '=', row.provider_refund_id).execute();
      row.status = 'processed';
    }
    return { found: true, status: row.status === 'processed' ? 'SUCCESSFUL' : 'FAILED', providerRefundId: row.provider_refund_id, raw: row };
  }

  private byKey(key: string) {
    return this.db.selectFrom('fake_provider_refunds').selectAll().where('idempotency_key', '=', key).executeTakeFirst();
  }
}

function toResult(r: { provider_refund_id: string; status: string }): RefundResult {
  return { outcome: r.status === 'processed' ? 'SUCCESSFUL' : 'PROCESSING', providerRefundId: r.provider_refund_id, raw: r };
}
