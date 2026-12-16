import { useEffect, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { api, downloadFile } from '../../lib/api.js';
import { formatDateTime, humanize, isOverdue, waitingFor } from '../../lib/format.js';
import type { Page, QueueCounts, QueueId, ReturnSummary } from '../../lib/types.js';
import { Button, Code, Empty, ErrorNote, Loading, Money, MoreButton, Status, usePageTitle } from '../../components/ui.js';

/** Work queues: each tab is a set of statuses one team acts on (same ids as the API's queue counts). */
const QUEUES = [
  { id: 'review', label: 'Needs review', statuses: 'PENDING_REVIEW' },
  { id: 'pickup', label: 'Awaiting pickup', statuses: 'APPROVED,PICKUP_SCHEDULED,PICKUP_FAILED' },
  { id: 'warehouse', label: 'At or heading to warehouse', statuses: 'PICKED_UP,RECEIVED' },
  { id: 'refund', label: 'Refund in progress', statuses: 'INSPECTED,REFUND_PENDING' },
  { id: 'closed', label: 'Closed', statuses: 'COMPLETED,REJECTED,CANCELLED,SENT_BACK' },
  { id: 'all', label: 'All', statuses: '' },
] as const;
type TabId = (typeof QUEUES)[number]['id'];
const OPEN: QueueId[] = ['review', 'pickup', 'warehouse', 'refund'];
const CLOSED_STATUSES = new Set(['COMPLETED', 'REJECTED', 'CANCELLED', 'SENT_BACK']);

export function AdminReturnsPage() {
  usePageTitle('Returns');
  const navigate = useNavigate();
  const search = useSearch({ from: '/shell/admin/returns' });
  const [text, setText] = useState('');
  const [term, setTerm] = useState('');

  const counts = useQuery({ queryKey: ['admin', 'queue-counts'], queryFn: () => api<QueueCounts>('/admin/queue-counts'), refetchInterval: 20_000 });

  // The tab comes from the URL. Without one, open on the first queue that has work,
  // chosen once so the page doesn't jump when a queue empties while you're reading it.
  const requested = QUEUES.find((x) => x.id === search.queue)?.id;
  const [auto, setAuto] = useState<TabId | null>(null);
  const countsReady = counts.isSuccess || counts.isError;
  useEffect(() => {
    if (requested || auto !== null || !countsReady) return;
    setAuto(OPEN.find((id) => (counts.data?.[id].count ?? 0) > 0) ?? 'review');
  }, [requested, auto, countsReady, counts.data]);
  const queue: TabId | null = requested ?? auto;
  const statuses = QUEUES.find((x) => x.id === queue)?.statuses ?? '';

  const q = useInfiniteQuery({
    queryKey: ['admin', 'returns', statuses, term],
    queryFn: ({ pageParam }) =>
      api<Page<ReturnSummary>>(`/admin/returns?limit=25${statuses ? `&status=${statuses}` : ''}${term ? `&q=${encodeURIComponent(term)}` : ''}${pageParam ? `&cursor=${pageParam}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (p) => p.nextCursor ?? undefined,
    refetchInterval: 20_000,
    enabled: queue !== null,
  });
  const exportCsv = useMutation({ mutationFn: () => downloadFile(`/admin/exports/returns.csv${statuses ? `?status=${statuses}` : ''}`, 'returns.csv') });
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <section>
      <div className="page-head">
        <h1>Returns</h1>
        <div className="page-tools">
          <form className="search" onSubmit={(e) => { e.preventDefault(); setTerm(text.trim()); }} role="search">
            <label className="sr-only" htmlFor="rs">Search returns</label>
            <input id="rs" placeholder="Return, order or customer" value={text} onChange={(e) => setText(e.target.value)} />
          </form>
          <Button variant="secondary" onClick={() => exportCsv.mutate()} busy={exportCsv.isPending} disabled={queue === null}>Export CSV</Button>
        </div>
      </div>
      <ErrorNote error={exportCsv.error} />
      <div className="tabs" role="tablist" aria-label="Return queues">
        {QUEUES.map((x) => {
          const n = counts.data?.[x.id].count;
          return (
            <button key={x.id} role="tab" aria-selected={queue === x.id} className={queue === x.id ? 'tab on' : 'tab'} onClick={() => void navigate({ to: '/admin/returns', search: { queue: x.id }, replace: true })}>
              {x.label}
              {n !== undefined && <span className={`tab-count${n > 0 && x.id !== 'closed' && x.id !== 'all' ? ' has-work' : ''}`}>{n}</span>}
            </button>
          );
        })}
      </div>
      {(queue === null || q.isPending) && <Loading />}
      <ErrorNote error={q.error} />
      {q.isSuccess && rows.length === 0 && (
        <Empty title={term ? 'No returns match your search' : 'Nothing in this queue'}>
          {term ? <p>Try the return number, order number or customer name.</p> : <p>New returns land here automatically.</p>}
        </Empty>
      )}
      {rows.length > 0 && (
        <table className="table dense">
          <thead>
            <tr><th>Return</th><th>Customer</th><th>Requested</th><th>Waiting</th><th className="num">Units</th><th className="num">Value</th><th>Method</th><th>Status</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const open = !CLOSED_STATUSES.has(r.status);
              return (
                <tr key={r.returnNo}>
                  <td><Link to="/admin/returns/$returnNo" params={{ returnNo: r.returnNo }}><Code>{r.returnNo}</Code></Link><br /><span className="small muted">{r.orderNo}</span></td>
                  <td>{r.customerName}</td>
                  <td className="small">{formatDateTime(r.requestedAt)}</td>
                  <td className="small">
                    {open ? (
                      <>
                        {waitingFor(r.updatedAt)}
                        {isOverdue(r.updatedAt) && <> <Status value="PENDING_REVIEW" label="Overdue" /></>}
                      </>
                    ) : <span className="muted">—</span>}
                  </td>
                  <td className="num">{r.units}</td>
                  <td className="num"><Money value={r.estimatedRefund} /></td>
                  <td className="small">{r.method === 'PICKUP' ? 'Pickup' : 'Self-ship'}</td>
                  <td><Status value={r.status} label={humanize(r.status)} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {q.hasNextPage && <MoreButton onClick={() => q.fetchNextPage()} busy={q.isFetchingNextPage} />}
    </section>
  );
}
