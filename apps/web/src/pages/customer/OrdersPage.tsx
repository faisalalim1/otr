import { useInfiniteQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { api } from '../../lib/api.js';
import { formatDate, ORDER_LABEL, plural } from '../../lib/format.js';
import { orderStatusView } from '../../lib/progress.js';
import type { OrderSummary, Page } from '../../lib/types.js';
import { Code, Empty, ErrorNote, ItemTile, Loading, Money, MoreButton, Status, usePageTitle } from '../../components/ui.js';

/** "Cotton T-shirt (Blue, M) and 1 more": what the order is, not just its number. */
function describeItems(o: OrderSummary) {
  if (!o.firstItemName) return plural(o.itemCount, 'item');
  return o.itemCount > 1 ? `${o.firstItemName} and ${o.itemCount - 1} more` : o.firstItemName;
}

export function OrdersPage() {
  usePageTitle('My orders');
  const q = useInfiniteQuery({
    queryKey: ['me', 'orders'],
    queryFn: ({ pageParam }) => api<Page<OrderSummary>>(`/me/orders?limit=10${pageParam ? `&cursor=${pageParam}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (p) => p.nextCursor ?? undefined,
  });
  const orders = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <section>
      <h1>My orders</h1>
      {q.isPending && <Loading />}
      <ErrorNote error={q.error} />
      {q.isSuccess && orders.length === 0 && <Empty title="No orders yet"><p>Orders you place will show up here. <Link to="/shop">Visit the shop</Link></p></Empty>}
      {orders.length > 0 && (
        <ul className="rows">
          {orders.map((o) => {
            const view = orderStatusView(o.status, o.pendingPayment, ORDER_LABEL);
            return (
              <li key={o.orderNo}>
                <Link to="/orders/$orderNo" params={{ orderNo: o.orderNo }} className="row-link row-order">
                  <ItemTile name={o.firstItemName} />
                  <span className="row-main">
                    <span className="row-title">{describeItems(o)}</span>
                    <span className="muted small">
                      <Code>{o.orderNo}</Code> · {formatDate(o.placedAt)}
                    </span>
                  </span>
                  <Status value={view.value} label={view.label} />
                  <Money value={o.grandTotal} />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {q.hasNextPage && <MoreButton onClick={() => q.fetchNextPage()} busy={q.isFetchingNextPage} />}
    </section>
  );
}
