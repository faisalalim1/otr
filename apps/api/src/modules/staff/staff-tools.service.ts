import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { RefundStatus, ReturnStatus } from '@otr/contracts';
import { AppError } from '../../common/app-error.js';
import { audit, type Actor, type Db } from '../../common/db-helpers.js';
import { toCsv } from '../../common/csv.js';
import { DB } from '../../common/tokens.js';
import { fromPaise, toPaise } from '../../domain/money.js';

/** Work queues: each is the set of statuses one team acts on. The web tabs use the same ids. */
export const RETURN_QUEUES = {
  review: ['PENDING_REVIEW'],
  pickup: ['APPROVED', 'PICKUP_SCHEDULED', 'PICKUP_FAILED'],
  warehouse: ['PICKED_UP', 'RECEIVED'],
  refund: ['INSPECTED', 'REFUND_PENDING'],
  closed: ['COMPLETED', 'REJECTED', 'CANCELLED', 'SENT_BACK'],
} as const;
export type QueueId = keyof typeof RETURN_QUEUES;

const EXPORT_LIMIT = 5000;
const DAY_MS = 24 * 3600 * 1000;

export const NoteBody = z.object({
  body: z.string().trim().min(1, 'Write a note first.').max(1000, 'Notes can be up to 1,000 characters.'),
});

export const PolicyBody = z.object({
  windowDays: z.number().int().min(1, 'At least 1 day.').max(90, 'At most 90 days.'),
  dayType: z.enum(['CALENDAR', 'BUSINESS']),
  autoApproveMaxAmount: z.string().trim().regex(/^\d{1,7}(\.\d{1,2})?$/, 'Enter an amount like 2000 or 2000.00.'),
  manualReviewReasons: z
    .array(z.string().trim().min(1))
    .max(20)
    .refine((xs) => new Set(xs).size === xs.length, 'Each reason may appear only once.'),
  maxPickupAttempts: z.number().int().min(1, 'At least 1 attempt.').max(5, 'At most 5 attempts.'),
});

export const ReturnExportQuery = z.object({
  status: z
    .string()
    .optional()
    .transform((s) => (s ? s.split(',').filter(Boolean) : []))
    .pipe(z.array(ReturnStatus)),
});
export const RefundExportQuery = z.object({ status: RefundStatus.optional() });

/** Staff-side reporting and settings: dashboard, queue counts, exports, notes and policy. */
@Injectable()
export class StaffToolsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  // ───── queues & dashboard ─────

  /** How many returns sit in each queue, and how long the oldest has been waiting there. */
  async queueCounts() {
    const rows = await sql<{ status: string; n: number; oldest: Date }>`
      select status, count(*)::int as n, min(updated_at) as oldest from returns group by status
    `.execute(this.db);
    const out = {} as Record<QueueId | 'all', { count: number; oldestAt: Date | null }>;
    for (const [id, statuses] of Object.entries(RETURN_QUEUES) as Array<[QueueId, readonly string[]]>) {
      const mine = rows.rows.filter((r) => statuses.includes(r.status));
      out[id] = {
        count: mine.reduce((a, r) => a + r.n, 0),
        oldestAt: mine.length ? new Date(Math.min(...mine.map((r) => new Date(r.oldest).getTime()))) : null,
      };
    }
    out.all = { count: rows.rows.reduce((a, r) => a + r.n, 0), oldestAt: null };
    return out;
  }

  async dashboard(now = new Date()) {
    const since = new Date(now.getTime() - 30 * DAY_MS);
    const [queues, refunds, volume, refunded, speed, rate, reasons] = await Promise.all([
      this.queueCounts(),
      sql<{ status: string; n: number; total: string }>`
        select status, count(*)::int as n, coalesce(sum(amount), 0)::numeric(18,2) as total
        from refunds where status <> 'SUCCESSFUL' group by status
      `.execute(this.db),
      sql<{ n: number }>`select count(*)::int as n from returns where requested_at >= ${since}`.execute(this.db),
      sql<{ n: number; total: string }>`
        select count(*)::int as n, coalesce(sum(amount), 0)::numeric(18,2) as total
        from refunds where status = 'SUCCESSFUL' and confirmed_at >= ${since}
      `.execute(this.db),
      sql<{ hours: number | null }>`
        select (avg(extract(epoch from (closed_at - requested_at))) / 3600)::float8 as hours
        from returns where status = 'COMPLETED' and closed_at >= ${since}
      `.execute(this.db),
      sql<{ delivered: number; returned: number }>`
        select
          (select count(*)::int from orders where status in ('DELIVERED', 'PARTIALLY_DELIVERED') and placed_at >= ${since}) as delivered,
          (select count(distinct r.order_id)::int from returns r join orders o on o.id = r.order_id
            where o.placed_at >= ${since} and r.status not in ('CANCELLED', 'REJECTED')) as returned
      `.execute(this.db),
      sql<{ code: string; label: string; units: number }>`
        select rr.code, rr.label, sum(ri.quantity_requested)::int as units
        from return_items ri
        join returns r on r.id = ri.return_id
        join return_reasons rr on rr.code = ri.reason_code
        where r.requested_at >= ${since}
        group by rr.code, rr.label
        order by units desc, rr.label
        limit 5
      `.execute(this.db),
    ]);

    const byStatus = (s: string) => refunds.rows.find((r) => r.status === s) ?? { n: 0, total: '0.00' };
    const { delivered, returned } = rate.rows[0]!;
    const hours = speed.rows[0]?.hours ?? null;
    return {
      generatedAt: now,
      queues,
      // Refunds that will not finish without someone acting on them.
      refundsNeedingAction: {
        failed: { count: byStatus('FAILED').n, amount: byStatus('FAILED').total },
        unknown: { count: byStatus('UNKNOWN').n, amount: byStatus('UNKNOWN').total },
        bankTransfer: { count: byStatus('PENDING_MANUAL').n, amount: byStatus('PENDING_MANUAL').total },
      },
      last30Days: {
        returnsRequested: volume.rows[0]!.n,
        refundsCompleted: refunded.rows[0]!.n,
        refundedAmount: refunded.rows[0]!.total,
        avgHoursToRefund: hours === null ? null : Math.round(hours * 10) / 10,
        deliveredOrders: delivered,
        ordersWithReturn: returned,
        returnRatePct: delivered > 0 ? Math.round((returned / delivered) * 1000) / 10 : null,
      },
      topReasons: reasons.rows,
    };
  }

  // ───── exports ─────

  async exportReturns(filter: { status: string[] }, actor: Actor) {
    const statuses = filter.status.length ? filter.status : null;
    const r = await sql<{
      return_no: string; order_no: string; name: string; email: string; status: string; method: string; units: number;
      estimated_refund: string; requested_at: Date; updated_at: Date; closed_at: Date | null; reasons: string | null;
    }>`
      select r.return_no, o.order_no, u.name, u.email, r.status, r.method,
        (select coalesce(sum(quantity_requested), 0)::int from return_items where return_id = r.id) as units,
        r.estimated_refund, r.requested_at, r.updated_at, r.closed_at,
        (select string_agg(distinct rr.label, '; ') from return_items ri join return_reasons rr on rr.code = ri.reason_code where ri.return_id = r.id) as reasons
      from returns r
      join orders o on o.id = r.order_id
      join users u on u.id = r.customer_id
      where (${statuses}::text[] is null or r.status = any(${statuses}::text[]))
      order by r.requested_at desc, r.id desc
      limit ${EXPORT_LIMIT}
    `.execute(this.db);
    await this.auditExport(actor, 'returns', r.rows.length, { status: filter.status });
    return toCsv(
      ['Return', 'Order', 'Customer', 'Email', 'Status', 'Method', 'Units', 'Estimated refund (INR)', 'Reasons', 'Requested at', 'Last update', 'Closed at'],
      r.rows.map((x) => [x.return_no, x.order_no, x.name, x.email, x.status, x.method, x.units, x.estimated_refund, x.reasons, x.requested_at, x.updated_at, x.closed_at]),
    );
  }

  async exportRefunds(filter: { status?: string }, actor: Actor) {
    const r = await sql<{
      refund_no: string; order_no: string; source_type: string; source_no: string | null; amount: string; status: string;
      created_at: Date; confirmed_at: Date | null; manual_reference: string | null; failure_reason: string | null;
    }>`
      select r.refund_no, o.order_no, r.source_type, coalesce(ret.return_no, c.cancellation_no) as source_no, r.amount, r.status,
        r.created_at, r.confirmed_at, r.manual_reference, r.failure_reason
      from refunds r
      join orders o on o.id = r.order_id
      left join returns ret on ret.id = r.return_id
      left join cancellations c on c.id = r.cancellation_id
      where (${filter.status ?? null}::text is null or r.status = ${filter.status ?? null}::text)
      order by r.created_at desc, r.id desc
      limit ${EXPORT_LIMIT}
    `.execute(this.db);
    await this.auditExport(actor, 'refunds', r.rows.length, { status: filter.status ?? null });
    return toCsv(
      ['Refund', 'Order', 'For', 'Reference', 'Amount (INR)', 'Status', 'Created at', 'Confirmed at', 'Bank reference', 'Failure reason'],
      r.rows.map((x) => [x.refund_no, x.order_no, x.source_type, x.source_no, x.amount, x.status, x.created_at, x.confirmed_at, x.manual_reference, x.failure_reason]),
    );
  }

  /** Exports carry customer data out of the system, so each one is recorded. */
  private async auditExport(actor: Actor, what: string, rows: number, filter: Record<string, unknown>) {
    await this.db.transaction().execute((tx) => audit(tx, actor, `export.${what}`, { type: 'export', id: what }, { after: { rows, filter } }));
  }

  // ───── internal notes ─────

  private async returnId(returnNo: string) {
    const r = await this.db.selectFrom('returns').select('id').where('return_no', '=', returnNo).executeTakeFirst();
    if (!r) throw new AppError('NOT_FOUND', 'Return not found.');
    return r.id;
  }

  async listNotes(returnNo: string) {
    const id = await this.returnId(returnNo);
    const rows = await this.db
      .selectFrom('return_notes as n')
      .innerJoin('users as u', 'u.id', 'n.author_id')
      .select(['n.id', 'n.body', 'n.created_at', 'u.name', 'u.role'])
      .where('n.return_id', '=', id)
      .orderBy('n.created_at', 'desc')
      .orderBy('n.id', 'desc')
      .execute();
    return rows.map((n) => ({ id: n.id, body: n.body, authorName: n.name, authorRole: n.role, createdAt: n.created_at }));
  }

  async addNote(returnNo: string, body: z.infer<typeof NoteBody>, actor: Actor) {
    const id = await this.returnId(returnNo);
    await this.db.transaction().execute(async (tx) => {
      const note = await tx.insertInto('return_notes').values({ return_id: id, author_id: actor.id!, body: body.body }).returning('id').executeTakeFirstOrThrow();
      // The audit entry records that a note was added, not its text (notes can hold personal details).
      await audit(tx, actor, 'return.note_added', { type: 'return', id: returnNo }, { after: { noteId: note.id, length: body.body.length } });
    });
    return this.listNotes(returnNo);
  }

  // ───── return policy ─────

  async policy() {
    const [p, reasons] = await Promise.all([
      this.db.selectFrom('return_policies').selectAll().where('is_active', '=', true).executeTakeFirst(),
      this.db.selectFrom('return_reasons').select(['code', 'label']).where('is_active', '=', true).orderBy('sort_order').execute(),
    ]);
    if (!p) throw new AppError('INTERNAL_ERROR', 'No active return policy is configured.');
    return { ...policyDto(p), reasons };
  }

  /**
   * Publishes a new policy version. Policies are never edited in place: every return keeps
   * the version it was created under (returns.policy_id), so a change only affects new returns.
   */
  async updatePolicy(body: z.infer<typeof PolicyBody>, expectedVersion: number, actor: Actor) {
    await this.db.transaction().execute(async (tx) => {
      const current = await tx.selectFrom('return_policies').selectAll().where('is_active', '=', true).forUpdate().executeTakeFirst();
      if (!current) throw new AppError('INTERNAL_ERROR', 'No active return policy is configured.');
      if (current.version !== expectedVersion) {
        throw new AppError('VERSION_CONFLICT', 'The policy was changed by someone else. Refresh and try again.', { currentVersion: current.version });
      }
      const known = new Set((await tx.selectFrom('return_reasons').select('code').where('is_active', '=', true).execute()).map((r) => r.code));
      const unknown = body.manualReviewReasons.filter((c) => !known.has(c));
      if (unknown.length) {
        throw new AppError('VALIDATION_FAILED', 'Some fields are missing or invalid.', { fields: { manualReviewReasons: `Unknown return reason: ${unknown.join(', ')}.` } });
      }
      const next = {
        window_days: body.windowDays,
        day_type: body.dayType,
        auto_approve_max_amount: fromPaise(toPaise(body.autoApproveMaxAmount)),
        manual_review_reasons: [...body.manualReviewReasons].sort(),
        max_pickup_attempts: body.maxPickupAttempts,
      };
      const before = {
        window_days: current.window_days,
        day_type: current.day_type,
        auto_approve_max_amount: current.auto_approve_max_amount,
        manual_review_reasons: [...current.manual_review_reasons].sort(),
        max_pickup_attempts: current.max_pickup_attempts,
      };
      if (JSON.stringify(before) === JSON.stringify(next)) return; // nothing changed: no new version

      const top = await tx.selectFrom('return_policies').select((eb) => eb.fn.max('version').as('v')).executeTakeFirstOrThrow();
      // Deactivate first: only one policy may be active (unique partial index).
      await tx.updateTable('return_policies').set({ is_active: false }).where('id', '=', current.id).execute();
      await tx
        .insertInto('return_policies')
        .values({
          ...next,
          version: Number(top.v) + 1,
          cutoff_inclusive: current.cutoff_inclusive,
          timezone: current.timezone,
          non_returnable_categories: current.non_returnable_categories,
          is_active: true,
        })
        .execute();
      await audit(tx, actor, 'policy.published', { type: 'policy', id: String(Number(top.v) + 1) }, { before: { version: current.version, ...before }, after: { version: Number(top.v) + 1, ...next } });
    });
    return this.policy();
  }
}

function policyDto(p: {
  version: number; window_days: number; day_type: string; auto_approve_max_amount: string; manual_review_reasons: string[];
  non_returnable_categories: string[]; max_pickup_attempts: number; timezone: string; published_at: Date;
}) {
  return {
    version: p.version,
    windowDays: p.window_days,
    dayType: p.day_type,
    autoApproveMaxAmount: p.auto_approve_max_amount,
    manualReviewReasons: p.manual_review_reasons,
    nonReturnableCategories: p.non_returnable_categories,
    maxPickupAttempts: p.max_pickup_attempts,
    timezone: p.timezone,
    publishedAt: p.published_at,
  };
}
