import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import { AppError } from '../../common/app-error.js';
import { audit, emit, nextNumber, SYSTEM_ACTOR, type Actor, type Db, type Tx } from '../../common/db-helpers.js';
import { DB } from '../../common/tokens.js';
import { allocateAcrossPayments } from '../../domain/refund-calc.js';
import { fromPaise, toPaise } from '../../domain/money.js';
import { rollUpRefundStatus } from '../../domain/state-machine.js';
import { PAYMENT_GATEWAYS, type PaymentGateways, type RefundLookup, type RefundResult } from '../../integrations/payments/payment-gateway.js';
import { lockReturn, notify, transitionReturn } from '../shared/workflow.js';

const IN_FLIGHT = ['UNKNOWN', 'PROCESSING'];

/**
 * Refund engine (US-06). Guarantees:
 *  - never more than was paid: amounts are reserved on order_payments before any provider call;
 *  - never paid twice: one idempotency key per attempt, sent to the provider; a timeout becomes
 *    UNKNOWN and is resolved by asking the provider, never by sending again;
 *  - "Successful" only after the provider confirms (API response, webhook or lookup).
 */
@Injectable()
export class RefundsService {
  private readonly log = new Logger('Refunds');
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PAYMENT_GATEWAYS) private readonly gateways: PaymentGateways,
  ) {}

  /** Creates a refund inside the caller's transaction and reserves the money on the payments. */
  async createRefund(
    tx: Tx,
    input: { orderId: string; customerId: string; sourceType: 'RETURN' | 'CANCELLATION'; returnId?: string; cancellationId?: string; amount: string },
    actor: Actor,
  ) {
    if (toPaise(input.amount) <= 0n) return null;
    const payments = await tx
      .selectFrom('order_payments')
      .selectAll()
      .where('order_id', '=', input.orderId)
      .where('status', '=', 'CAPTURED')
      .orderBy('captured_at', 'desc')
      .orderBy('id')
      .forUpdate()
      .execute();
    if (!payments.length) return null; // nothing was paid, nothing to give back

    let allocation: Array<{ paymentId: string; amount: string }>;
    try {
      allocation = allocateAcrossPayments(
        input.amount,
        payments.map((p) => ({ id: p.id, refundable: fromPaise(toPaise(p.captured_amount) - toPaise(p.refunded_amount)) })),
      );
    } catch {
      throw new AppError('REFUND_EXCEEDS_BALANCE', 'This refund would exceed the amount paid for the order.');
    }

    const refundNo = await nextNumber(tx, 'refund_no_seq', 'REF');
    const attempts: Array<{ paymentId: string; amount: string; status: string; key: string }> = [];
    for (const [i, a] of allocation.entries()) {
      await reserve(tx, a.paymentId, a.amount);
      const pay = payments.find((p) => p.id === a.paymentId)!;
      attempts.push({ paymentId: a.paymentId, amount: a.amount, status: pay.provider === 'COD' ? 'PENDING_MANUAL' : 'PENDING', key: `${refundNo}-${i + 1}-1` });
    }
    const status = rollUpRefundStatus(attempts.map((a) => a.status));
    const refund = await tx
      .insertInto('refunds')
      .values({
        refund_no: refundNo,
        order_id: input.orderId,
        source_type: input.sourceType,
        return_id: input.returnId ?? null,
        cancellation_id: input.cancellationId ?? null,
        amount: input.amount,
        status,
        initiated_by: actor.id,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await tx
      .insertInto('refund_attempts')
      .values(attempts.map((a) => ({ refund_id: refund.id, order_payment_id: a.paymentId, attempt_no: 1, amount: a.amount, idempotency_key: a.key, status: a.status })))
      .execute();
    await audit(tx, actor, 'refund.created', { type: 'refund', id: refundNo }, { after: { amount: input.amount, status, source: input.sourceType } });
    if (attempts.some((a) => a.status === 'PENDING')) await emit(tx, 'RefundRequested', { type: 'refund', id: refund.id }, { refundId: refund.id });
    await notify(tx, 'refund_initiated', input.customerId, { refundNo, amount: input.amount }, `refund_initiated:${refundNo}`);
    return refund;
  }

  /** Worker: sends every PENDING attempt to its provider. Safe to run twice or concurrently. */
  async process(refundId: string) {
    const pending = await this.db.selectFrom('refund_attempts').select('id').where('refund_id', '=', refundId).where('status', '=', 'PENDING').execute();
    for (const { id } of pending) {
      // Claim the attempt (PENDING → PROCESSING) and commit BEFORE calling the provider.
      const claimed = await this.db.transaction().execute(async (tx) => {
        const row = await tx
          .selectFrom('refund_attempts as a')
          .innerJoin('order_payments as p', 'p.id', 'a.order_payment_id')
          .innerJoin('refunds as r', 'r.id', 'a.refund_id')
          .select(['a.id', 'a.amount', 'a.idempotency_key', 'p.provider', 'p.provider_payment_id', 'r.refund_no'])
          .where('a.id', '=', id)
          .where('a.status', '=', 'PENDING')
          .forUpdate()
          .skipLocked()
          .executeTakeFirst();
        if (!row) return null;
        await tx.updateTable('refund_attempts').set({ status: 'PROCESSING', sent_at: new Date() }).where('id', '=', id).execute();
        return row;
      });
      if (!claimed) continue;

      const gateway = this.gateways[claimed.provider as 'RAZORPAY' | 'FAKE'];
      let result: RefundResult;
      if (!gateway) {
        result = { outcome: 'FAILED', error: `Payment provider ${claimed.provider} is not configured`, raw: null };
      } else if (!claimed.provider_payment_id) {
        result = { outcome: 'FAILED', error: 'The original payment has no provider payment ID', raw: null };
      } else {
        result = await gateway.refund({
          paymentId: claimed.provider_payment_id,
          amountPaise: toPaise(claimed.amount),
          idempotencyKey: claimed.idempotency_key,
          notes: { refund_no: claimed.refund_no },
        });
      }
      await this.db.transaction().execute(async (tx) => {
        await this.applyAttemptResult(tx, id, result);
        await this.syncStatus(tx, refundId, SYSTEM_ACTOR);
      });
    }
  }

  /** Worker / staff "Check status": resolves UNKNOWN and PROCESSING attempts by asking the provider. */
  async reconcile(refundId: string, actor: Actor = SYSTEM_ACTOR) {
    const attempts = await this.db
      .selectFrom('refund_attempts as a')
      .innerJoin('order_payments as p', 'p.id', 'a.order_payment_id')
      .select(['a.id', 'a.status', 'a.idempotency_key', 'a.provider_refund_id', 'a.sent_at', 'p.provider', 'p.provider_payment_id'])
      .where('a.refund_id', '=', refundId)
      .where('a.status', 'in', IN_FLIGHT)
      .execute();
    for (const a of attempts) {
      const gateway = this.gateways[a.provider as 'RAZORPAY' | 'FAKE'];
      if (!gateway || !a.provider_payment_id) continue;
      let found: RefundLookup;
      try {
        found = await gateway.findRefund({ paymentId: a.provider_payment_id, idempotencyKey: a.idempotency_key, providerRefundId: a.provider_refund_id });
      } catch (err) {
        this.log.warn(`Lookup failed for attempt ${a.id}: ${(err as Error).message}`);
        continue; // try again next run
      }
      await this.db.transaction().execute(async (tx) => {
        if (found.found) {
          await this.setAttempt(tx, a.id, found.status, { providerRefundId: found.providerRefundId, raw: found.raw });
        } else {
          const ageMs = a.sent_at ? Date.now() - new Date(a.sent_at).getTime() : Infinity;
          // The provider has no record of our key after a grace period: the refund was never created.
          if (!a.provider_refund_id && ageMs > 60_000) {
            await this.setAttempt(tx, a.id, 'FAILED', { error: 'Provider has no record of this refund; safe to retry.' });
          }
        }
        await this.syncStatus(tx, refundId, actor);
      });
    }
    return this.get(refundId);
  }

  /** Scheduled: reconcile every refund with an attempt in flight for more than a minute. */
  async reconcileDue() {
    const due = await this.db
      .selectFrom('refund_attempts')
      .select('refund_id')
      .distinct()
      .where('status', 'in', IN_FLIGHT)
      .where('sent_at', '<', new Date(Date.now() - 60_000))
      .execute();
    for (const r of due) await this.reconcile(r.refund_id);
    return due.length;
  }

  /** Provider webhook (e.g. Razorpay refund.processed / refund.failed). */
  async applyProviderUpdate(update: { providerRefundId: string; receipt: string | null; status: 'SUCCESSFUL' | 'PROCESSING' | 'FAILED'; raw: unknown }) {
    return this.db.transaction().execute(async (tx) => {
      const attempt = await tx
        .selectFrom('refund_attempts')
        .select(['id', 'refund_id'])
        .where((eb) =>
          update.receipt
            ? eb.or([eb('provider_refund_id', '=', update.providerRefundId), eb('idempotency_key', '=', update.receipt)])
            : eb('provider_refund_id', '=', update.providerRefundId),
        )
        .executeTakeFirst();
      if (!attempt) return false;
      await this.setAttempt(tx, attempt.id, update.status, { providerRefundId: update.providerRefundId, raw: update.raw });
      await this.syncStatus(tx, attempt.refund_id, { id: null, role: 'PROVIDER', type: 'PROVIDER' });
      return true;
    });
  }

  /** Finance: retry a FAILED refund with new attempts (new idempotency keys) for the failed parts. */
  async retry(refundNo: string, actor: Actor) {
    return this.db.transaction().execute(async (tx) => {
      const refund = await tx.selectFrom('refunds').selectAll().where('refund_no', '=', refundNo).forUpdate().executeTakeFirst();
      if (!refund) throw new AppError('NOT_FOUND', 'Refund not found.');
      if (refund.status !== 'FAILED') throw new AppError('INVALID_STATE_TRANSITION', `Only failed refunds can be retried (this one is ${refund.status}).`);
      const attempts = await tx.selectFrom('refund_attempts').selectAll().where('refund_id', '=', refund.id).orderBy('attempt_no', 'desc').execute();
      const latestByPayment = new Map<string, (typeof attempts)[number]>();
      for (const a of attempts) if (!latestByPayment.has(a.order_payment_id)) latestByPayment.set(a.order_payment_id, a);
      let created = 0;
      for (const a of latestByPayment.values()) {
        if (a.status !== 'FAILED') continue;
        await reserve(tx, a.order_payment_id, a.amount);
        const n = a.attempt_no + 1;
        await tx
          .insertInto('refund_attempts')
          .values({
            refund_id: refund.id,
            order_payment_id: a.order_payment_id,
            attempt_no: n,
            amount: a.amount,
            idempotency_key: a.idempotency_key.replace(/-\d+$/, `-${n}`),
            status: 'PENDING',
          })
          .execute();
        created++;
      }
      if (!created) throw new AppError('INVALID_STATE_TRANSITION', 'Nothing to retry.');
      await this.syncStatus(tx, refund.id, actor);
      await audit(tx, actor, 'refund.retried', { type: 'refund', id: refundNo }, { after: { newAttempts: created } });
      await emit(tx, 'RefundRequested', { type: 'refund', id: refund.id }, { refundId: refund.id });
      return refund.id;
    }).then((id) => this.get(id));
  }

  /** Finance: record a manual (bank/UPI) payout for a COD refund, with the transfer reference. */
  async completeManually(refundNo: string, reference: string, actor: Actor) {
    const id = await this.db.transaction().execute(async (tx) => {
      const refund = await tx.selectFrom('refunds').selectAll().where('refund_no', '=', refundNo).forUpdate().executeTakeFirst();
      if (!refund) throw new AppError('NOT_FOUND', 'Refund not found.');
      if (refund.status !== 'PENDING_MANUAL') throw new AppError('INVALID_STATE_TRANSITION', 'Only manual (COD) refunds can be completed this way.');
      const manual = await tx.selectFrom('refund_attempts').select(['id']).where('refund_id', '=', refund.id).where('status', '=', 'PENDING_MANUAL').execute();
      for (const [i, a] of manual.entries()) {
        await this.setAttempt(tx, a.id, 'SUCCESSFUL', { providerRefundId: `MANUAL:${refundNo}:${i + 1}:${reference}` });
      }
      await tx.updateTable('refunds').set({ manual_reference: reference }).where('id', '=', refund.id).execute();
      await audit(tx, actor, 'refund.manual_completed', { type: 'refund', id: refundNo }, { after: { reference } });
      await this.syncStatus(tx, refund.id, actor);
      return refund.id;
    });
    return this.get(id);
  }

  // ───── internals ─────

  private async applyAttemptResult(tx: Tx, attemptId: string, result: RefundResult) {
    if (result.outcome === 'UNKNOWN') return this.setAttempt(tx, attemptId, 'UNKNOWN', { error: result.error });
    if (result.outcome === 'FAILED') return this.setAttempt(tx, attemptId, 'FAILED', { error: result.error, raw: result.raw });
    return this.setAttempt(tx, attemptId, result.outcome, { providerRefundId: result.providerRefundId, raw: result.raw });
  }

  /**
   * Moves an attempt to a new status. SUCCESSFUL is final. Moving to FAILED releases the
   * reserved amount exactly once (guarded by the status change itself).
   */
  private async setAttempt(tx: Tx, attemptId: string, status: string, info: { providerRefundId?: string; error?: string; raw?: unknown }) {
    const row = await tx
      .updateTable('refund_attempts')
      .set({
        status,
        ...(info.providerRefundId ? { provider_refund_id: info.providerRefundId } : {}),
        error: info.error ?? null,
        ...(info.raw !== undefined ? { last_response: JSON.stringify(info.raw) } : {}),
      })
      .where('id', '=', attemptId)
      .where('status', 'not in', ['SUCCESSFUL', 'FAILED'])
      .returning(['order_payment_id', 'amount'])
      .executeTakeFirst();
    if (row && status === 'FAILED') {
      await tx
        .updateTable('order_payments')
        .set({ refunded_amount: sql`refunded_amount - ${row.amount}::numeric` })
        .where('id', '=', row.order_payment_id)
        .execute();
    }
  }

  /** Rolls the refund status up from its latest attempts and runs the side effects of a change. */
  async syncStatus(tx: Tx, refundId: string, actor: Actor) {
    const refund = await tx.selectFrom('refunds').selectAll().where('id', '=', refundId).forUpdate().executeTakeFirstOrThrow();
    const attempts = await tx.selectFrom('refund_attempts').selectAll().where('refund_id', '=', refundId).orderBy('attempt_no', 'desc').execute();
    const latest = new Map<string, (typeof attempts)[number]>();
    for (const a of attempts) if (!latest.has(a.order_payment_id)) latest.set(a.order_payment_id, a);
    const next = rollUpRefundStatus([...latest.values()].map((a) => a.status));
    if (next === refund.status) return refund;

    const failure = [...latest.values()].find((a) => a.status === 'FAILED')?.error ?? null;
    const updated = await tx
      .updateTable('refunds')
      .set({
        status: next,
        version: refund.version + 1,
        failure_reason: next === 'FAILED' ? failure : null,
        confirmed_at: next === 'SUCCESSFUL' ? new Date() : null,
      })
      .where('id', '=', refundId)
      .returningAll()
      .executeTakeFirstOrThrow();
    await audit(tx, actor, `refund.${next.toLowerCase()}`, { type: 'refund', id: refund.refund_no }, { before: { status: refund.status }, after: { status: next }, reason: failure ?? undefined });

    if (next === 'SUCCESSFUL') {
      const order = await tx.selectFrom('orders').select('customer_id').where('id', '=', refund.order_id).executeTakeFirstOrThrow();
      await notify(tx, 'refund_successful', order.customer_id, { refundNo: refund.refund_no, amount: refund.amount }, `refund_successful:${refund.refund_no}`);
      if (refund.return_id) {
        const ret = await lockReturn(tx, { id: refund.return_id });
        if (ret.status === 'REFUND_PENDING') await transitionReturn(tx, ret, 'COMPLETED', actor, { note: `Refund ${refund.refund_no} confirmed` });
      }
    }
    return updated;
  }

  // ───── queries ─────

  async get(refundId: string) {
    const refund = await this.db
      .selectFrom('refunds as r')
      .innerJoin('orders as o', 'o.id', 'r.order_id')
      .leftJoin('returns as ret', 'ret.id', 'r.return_id')
      .leftJoin('cancellations as c', 'c.id', 'r.cancellation_id')
      .select([
        'r.id', 'r.refund_no', 'r.amount', 'r.currency', 'r.status', 'r.source_type', 'r.failure_reason', 'r.manual_reference',
        'r.confirmed_at', 'r.created_at', 'r.version', 'o.order_no', 'o.customer_id', 'ret.return_no', 'c.cancellation_no',
      ])
      .where('r.id', '=', refundId)
      .executeTakeFirst();
    if (!refund) throw new AppError('NOT_FOUND', 'Refund not found.');
    const attempts = await this.db
      .selectFrom('refund_attempts as a')
      .innerJoin('order_payments as p', 'p.id', 'a.order_payment_id')
      .select(['a.attempt_no', 'a.amount', 'a.status', 'a.provider_refund_id', 'a.error', 'a.sent_at', 'a.created_at', 'p.method', 'p.provider'])
      .where('a.refund_id', '=', refundId)
      .orderBy('a.created_at')
      .orderBy('a.attempt_no')
      .execute();
    return { ...toRefundDto(refund), attempts };
  }

  async getByNo(refundNo: string) {
    const r = await this.db.selectFrom('refunds').select('id').where('refund_no', '=', refundNo).executeTakeFirst();
    if (!r) throw new AppError('NOT_FOUND', 'Refund not found.');
    return this.get(r.id);
  }

  async list(filter: { status?: string; limit: number; cursor?: string }) {
    let q = this.db
      .selectFrom('refunds as r')
      .innerJoin('orders as o', 'o.id', 'r.order_id')
      .leftJoin('returns as ret', 'ret.id', 'r.return_id')
      .leftJoin('cancellations as c', 'c.id', 'r.cancellation_id')
      .select([
        'r.id', 'r.refund_no', 'r.amount', 'r.currency', 'r.status', 'r.source_type', 'r.failure_reason', 'r.manual_reference',
        'r.confirmed_at', 'r.created_at', 'r.version', 'o.order_no', 'o.customer_id', 'ret.return_no', 'c.cancellation_no',
      ])
      .orderBy('r.created_at', 'desc')
      .orderBy('r.id', 'desc')
      .limit(filter.limit + 1);
    if (filter.status) q = q.where('r.status', '=', filter.status);
    if (filter.cursor) {
      const [ts, id] = decodeCursor(filter.cursor);
      q = q.where((eb) => eb.or([eb('r.created_at', '<', new Date(ts)), eb.and([eb('r.created_at', '=', new Date(ts)), eb('r.id', '<', id)])]));
    }
    const rows = await q.execute();
    const page = rows.slice(0, filter.limit);
    const last = page.at(-1);
    return { items: page.map(toRefundDto), nextCursor: rows.length > filter.limit && last ? encodeCursor(last.created_at, last.id) : null };
  }
}

async function reserve(tx: Tx, paymentId: string, amount: string) {
  const r = await tx
    .updateTable('order_payments')
    .set({ refunded_amount: sql`refunded_amount + ${amount}::numeric` })
    .where('id', '=', paymentId)
    .where(sql<boolean>`captured_amount - refunded_amount >= ${amount}::numeric`)
    .executeTakeFirst();
  if (Number(r.numUpdatedRows) !== 1) throw new AppError('REFUND_EXCEEDS_BALANCE', 'This refund would exceed the amount paid for the order.');
}

function toRefundDto(r: {
  refund_no: string; amount: string; currency: string; status: string; source_type: string; failure_reason: string | null;
  manual_reference: string | null; confirmed_at: Date | null; created_at: Date; version: number; order_no: string;
  return_no: string | null; cancellation_no: string | null;
}) {
  return {
    refundNo: r.refund_no,
    amount: r.amount,
    currency: r.currency,
    status: r.status,
    sourceType: r.source_type,
    failureReason: r.failure_reason,
    manualReference: r.manual_reference,
    confirmedAt: r.confirmed_at,
    createdAt: r.created_at,
    version: r.version,
    orderNo: r.order_no,
    returnNo: r.return_no,
    cancellationNo: r.cancellation_no,
  };
}

export function encodeCursor(ts: Date, id: string) {
  return Buffer.from(`${new Date(ts).toISOString()}|${id}`).toString('base64url');
}
export function decodeCursor(c: string): [string, string] {
  const [ts, id] = Buffer.from(c, 'base64url').toString().split('|');
  if (!ts || !id || Number.isNaN(Date.parse(ts))) throw new AppError('VALIDATION_FAILED', 'Invalid cursor.');
  return [ts, id];
}
