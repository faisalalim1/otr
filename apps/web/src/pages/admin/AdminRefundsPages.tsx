import { useMemo, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { api, ApiError, downloadFile, newKey } from '../../lib/api.js';
import { reference as referenceFilter } from '../../lib/inputs.js';
import { useAuth } from '../../lib/auth.js';
import { formatDateTime, humanize, REFUND_LABEL } from '../../lib/format.js';
import type { Page, RefundDetail, RefundSummary } from '../../lib/types.js';
import { Button, Code, Empty, ErrorNote, Field, KV, Loading, Money, MoreButton, Note, Status, usePageTitle, When } from '../../components/ui.js';

const FILTERS = [
  ['', 'All'],
  ['UNKNOWN', 'Checking with provider'],
  ['FAILED', 'Failed'],
  ['PENDING_MANUAL', 'Bank transfer to do'],
  ['PROCESSING', 'Processing'],
  ['SUCCESSFUL', 'Refunded'],
] as const;

export function AdminRefundsPage() {
  const [status, setStatus] = useState('');
  const q = useInfiniteQuery({
    queryKey: ['admin', 'refunds', status],
    queryFn: ({ pageParam }) => api<Page<RefundSummary>>(`/admin/refunds?limit=25${status ? `&status=${status}` : ''}${pageParam ? `&cursor=${pageParam}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (p) => p.nextCursor ?? undefined,
    refetchInterval: 15_000,
  });
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];
  const exportCsv = useMutation({ mutationFn: () => downloadFile(`/admin/exports/refunds.csv${status ? `?status=${status}` : ''}`, 'refunds.csv') });
  usePageTitle('Refunds');
  return (
    <section>
      <div className="page-head">
        <h1>Refunds</h1>
        <Button variant="secondary" onClick={() => exportCsv.mutate()} busy={exportCsv.isPending}>Export CSV</Button>
      </div>
      <ErrorNote error={exportCsv.error} />
      <div className="tabs" role="tablist" aria-label="Refund status">
        {FILTERS.map(([v, l]) => (
          <button key={v} role="tab" aria-selected={status === v} className={status === v ? 'tab on' : 'tab'} onClick={() => setStatus(v)}>{l}</button>
        ))}
      </div>
      {q.isPending && <Loading />}
      <ErrorNote error={q.error} />
      {q.isSuccess && rows.length === 0 && <Empty title="No refunds here" />}
      {rows.length > 0 && (
        <table className="table dense">
          <thead><tr><th>Refund</th><th>For</th><th>Created</th><th className="num">Amount</th><th>Status</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.refundNo}>
                <td><Link to="/admin/refunds/$refundNo" params={{ refundNo: r.refundNo }}><Code>{r.refundNo}</Code></Link></td>
                <td className="small">{r.sourceType === 'RETURN' ? `Return ${r.returnNo}` : `Cancellation ${r.cancellationNo}`}<br /><span className="muted">{r.orderNo}</span></td>
                <td className="small">{formatDateTime(r.createdAt)}</td>
                <td className="num"><Money value={r.amount} /></td>
                <td><Status value={r.status} label={REFUND_LABEL[r.status] ?? r.status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {q.hasNextPage && <MoreButton onClick={() => q.fetchNextPage()} busy={q.isFetchingNextPage} />}
    </section>
  );
}

export function AdminRefundPage() {
  const { refundNo } = useParams({ from: '/shell/admin/refunds/$refundNo' });
  const { can } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin', 'refund', refundNo], queryFn: () => api<RefundDetail>(`/admin/refunds/${refundNo}`), refetchInterval: 5_000 });
  const retryKey = useMemo(() => newKey(), [q.data?.version]);
  const done = () => qc.invalidateQueries({ queryKey: ['admin'] });
  const check = useMutation({ mutationFn: () => api(`/admin/refunds/${refundNo}/check`, { method: 'POST' }), onSuccess: done });
  const retry = useMutation({ mutationFn: () => api(`/admin/refunds/${refundNo}/retry`, { method: 'POST', idempotencyKey: retryKey }), onSuccess: done });

  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorNote error={q.error} />;
  const r = q.data;

  return (
    <section className="detail wide">
      <header className="detail-head">
        <p className="crumb"><Link to="/admin/refunds">Refunds</Link></p>
        <h1>Refund <Code>{r.refundNo}</Code> <Status value={r.status} label={REFUND_LABEL[r.status] ?? r.status} /></h1>
      </header>
      <KV
        rows={[
          ['Amount', <Money key="a" value={r.amount} strong />],
          ['For', r.returnNo ? <Link key="l" to="/admin/returns/$returnNo" params={{ returnNo: r.returnNo }}>Return {r.returnNo}</Link> : `Cancellation ${r.cancellationNo}`],
          ['Order', <Link key="o" to="/admin/orders/$orderNo" params={{ orderNo: r.orderNo }}>{r.orderNo}</Link>],
          ['Created', <When key="c" iso={r.createdAt} />],
          ['Confirmed', <When key="f" iso={r.confirmedAt} />],
          ['Bank reference', r.manualReference ?? '—'],
        ]}
      />
      {r.status === 'UNKNOWN' && <Note tone="warn">The provider didn't answer in time. We never send it again blindly: "Check status" asks the provider whether the refund exists. This also runs automatically every minute.</Note>}
      {r.failureReason && <Note tone="bad">{r.failureReason}</Note>}

      {can('refunds.manage') && (
        <div className="actions">
          {['UNKNOWN', 'PROCESSING', 'PENDING'].includes(r.status) && <Button variant="secondary" onClick={() => check.mutate()} busy={check.isPending}>Check status</Button>}
          {r.status === 'FAILED' && <Button onClick={() => retry.mutate()} busy={retry.isPending}>Retry refund</Button>}
        </div>
      )}
      <ErrorNote error={check.error ?? retry.error} />
      {r.status === 'PENDING_MANUAL' && can('refunds.manage') && <ManualComplete refundNo={r.refundNo} amount={r.amount} />}

      <h2>Attempts</h2>
      <table className="table dense">
        <thead><tr><th>#</th><th>Paid with</th><th className="num">Amount</th><th>Status</th><th>Provider reference</th><th>Sent</th><th>Error</th></tr></thead>
        <tbody>
          {r.attempts.map((a) => (
            <tr key={`${a.method}-${a.attempt_no}-${a.created_at}`}>
              <td>{a.attempt_no}</td>
              <td className="small">{humanize(a.method)} · {a.provider}</td>
              <td className="num"><Money value={a.amount} /></td>
              <td><Status value={a.status} label={REFUND_LABEL[a.status] ?? a.status} /></td>
              <td className="small">{a.provider_refund_id ? <Code>{a.provider_refund_id}</Code> : '—'}</td>
              <td className="small"><When iso={a.sent_at} /></td>
              <td className="small">{a.error ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function ManualComplete({ refundNo, amount }: { refundNo: string; amount: string }) {
  const qc = useQueryClient();
  const [reference, setReference] = useState('');
  const key = useMemo(() => newKey(), []);
  const m = useMutation({
    mutationFn: () => api(`/admin/refunds/${refundNo}/manual-complete`, { method: 'POST', idempotencyKey: key, body: { reference: reference.trim() } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin'] }),
  });
  const fieldErr = m.error instanceof ApiError ? m.error.fields.reference : undefined;
  return (
    <div className="panel">
      <h2>Record bank transfer</h2>
      <p className="small muted">Cash-on-delivery orders are refunded by bank transfer. Send <Money value={amount} /> to the customer, then record the UTR here.</p>
      <form onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        <Field label="UTR / transfer reference" htmlFor="utr" error={fieldErr}>
          <input id="utr" value={reference} onChange={(e) => setReference(referenceFilter(e.target.value, 64))} autoComplete="off" />
        </Field>
        <ErrorNote error={m.error} />
        <Button type="submit" busy={m.isPending} disabled={reference.trim().length < 4}>Mark as refunded</Button>
      </form>
    </div>
  );
}
