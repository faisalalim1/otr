import { useInfiniteQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { api } from '../../lib/api.js';
import { formatDate } from '../../lib/format.js';
import type { Page, ReturnSummary } from '../../lib/types.js';
import { Code, Empty, ErrorNote, Loading, Money, MoreButton, Status } from '../../components/ui.js';

export function ReturnsPage() {
  const q = useInfiniteQuery({
    queryKey: ['me', 'returns'],
    queryFn: ({ pageParam }) => api<Page<ReturnSummary>>(`/me/returns?limit=10${pageParam ? `&cursor=${pageParam}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (p) => p.nextCursor ?? undefined,
  });
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <section>
      <h1>My returns</h1>
      {q.isPending && <Loading />}
      <ErrorNote error={q.error} />
      {q.isSuccess && rows.length === 0 && (
        <Empty title="No returns">
          To return something, open the order from <Link to="/orders">My orders</Link> and choose Return items.
        </Empty>
      )}
      {rows.length > 0 && (
        <ul className="rows">
          {rows.map((r) => (
            <li key={r.returnNo}>
              <Link to="/returns/$returnNo" params={{ returnNo: r.returnNo }} className="row-link">
                <span className="row-main">
                  <Code>{r.returnNo}</Code>
                  <span className="muted small">Order {r.orderNo} · {formatDate(r.requestedAt)} · {r.units} {r.units === 1 ? 'unit' : 'units'}</span>
                </span>
                <Status value={r.status} label={r.label} />
                <Money value={r.estimatedRefund} />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {q.hasNextPage && <MoreButton onClick={() => q.fetchNextPage()} busy={q.isFetchingNextPage} />}
    </section>
  );
}
