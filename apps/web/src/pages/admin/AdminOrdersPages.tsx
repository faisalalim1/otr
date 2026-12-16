import { useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { api, newKey } from '../../lib/api.js';
import { code } from '../../lib/inputs.js';
import { useAuth } from '../../lib/auth.js';
import { formatDateTime, humanize, ORDER_LABEL, REFUND_LABEL, SHIPMENT_LABEL } from '../../lib/format.js';
import type { OrderDetail, OrderSummary, Page } from '../../lib/types.js';
import { Button, Code, Empty, ErrorNote, Field, KV, Loading, Money, MoreButton, Note, Status, Timeline, useToast } from '../../components/ui.js';
import { CourierSimulator } from '../../components/CourierSimulator.js';

export function AdminOrdersPage() {
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const q = useInfiniteQuery({
    queryKey: ['admin', 'orders', term],
    queryFn: ({ pageParam }) => api<Page<OrderSummary>>(`/admin/orders?limit=25${term ? `&q=${encodeURIComponent(term)}` : ''}${pageParam ? `&cursor=${pageParam}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (p) => p.nextCursor ?? undefined,
  });
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <section>
      <div className="page-head">
        <h1>Orders</h1>
        <form className="search" role="search" onSubmit={(e) => { e.preventDefault(); setTerm(search.trim()); }}>
          <label className="sr-only" htmlFor="os">Search orders</label>
          <input id="os" placeholder="Order number, name or email" value={search} onChange={(e) => setSearch(e.target.value)} />
        </form>
      </div>
      {q.isPending && <Loading />}
      <ErrorNote error={q.error} />
      {q.isSuccess && rows.length === 0 && <Empty title="No orders match" />}
      {rows.length > 0 && (
        <table className="table dense">
          <thead><tr><th>Order</th><th>Customer</th><th>Placed</th><th className="num">Items</th><th className="num">Total</th><th>Status</th></tr></thead>
          <tbody>
            {rows.map((o) => (
              <tr key={o.orderNo}>
                <td><Link to="/admin/orders/$orderNo" params={{ orderNo: o.orderNo }}><Code>{o.orderNo}</Code></Link></td>
                <td>{o.customerName}<br /><span className="small muted">{o.customerEmail}</span></td>
                <td className="small">{formatDateTime(o.placedAt)}</td>
                <td className="num">{o.itemCount}</td>
                <td className="num"><Money value={o.grandTotal} /></td>
                <td><Status value={o.status} label={ORDER_LABEL[o.status] ?? o.status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {q.hasNextPage && <MoreButton onClick={() => q.fetchNextPage()} busy={q.isFetchingNextPage} />}
    </section>
  );
}

export function AdminOrderPage() {
  const { orderNo } = useParams({ from: '/shell/admin/orders/$orderNo' });
  const { can } = useAuth();
  const q = useQuery({ queryKey: ['admin', 'order', orderNo], queryFn: () => api<OrderDetail>(`/admin/orders/${orderNo}`), refetchInterval: 5_000 });
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorNote error={q.error} />;
  const o = q.data;
  return (
    <section className="workbench">
      <div className="wb-main">
        <header className="detail-head">
          <p className="crumb"><Link to="/admin/orders">Orders</Link></p>
          <h1>Order <Code>{o.orderNo}</Code> <Status value={o.status} label={ORDER_LABEL[o.status] ?? o.status} /></h1>
        </header>
        <KV
          rows={[
            ['Customer', o.customer ? `${o.customer.name} (${o.customer.email})` : '—'],
            ['Deliver to', `${o.shippingAddress.line1}, ${o.shippingAddress.city} ${o.shippingAddress.pincode}`],
            ['Paid', <span key="p"><Money value={o.payment.paid} /> {o.payment.methods.map((m) => `${humanize(m.method)} (${m.provider})`).join(' + ')}</span>],
            ['Refunded or reserved', <Money key="r" value={o.payment.refunded} />],
          ]}
        />
        <h2>Items</h2>
        <table className="table dense">
          <thead><tr><th>Item</th><th className="num">Ordered</th><th className="num">Shipped</th><th className="num">Delivered</th><th className="num">Cancelled</th><th className="num">In return</th><th className="num">Returned</th><th className="num">Line total</th></tr></thead>
          <tbody>
            {o.items.map((i) => (
              <tr key={i.id}>
                <td>{i.name}<br /><span className="small muted">{i.sku} · {i.category}{i.isReturnable ? '' : ' · final sale'}</span></td>
                <td className="num">{i.qty.ordered}</td><td className="num">{i.qty.shipped}</td><td className="num">{i.qty.delivered}</td>
                <td className="num">{i.qty.cancelled}</td><td className="num">{i.qty.inReturn}</td><td className="num">{i.qty.returned}</td>
                <td className="num"><Money value={i.lineTotal} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        <h2>Shipments</h2>
        {o.shipments.length === 0 && <p className="muted">Not shipped yet.</p>}
        {can('pickups.manage') && <ShipPanel order={o} />}
        {o.shipments.map((s) => (
          <article key={s.id} className="shipment">
            <p>
              <strong>{s.direction === 'OUTBOUND' ? 'To customer' : 'Return to warehouse'}</strong> <Code>{s.awb ?? '—'}</Code>{' '}
              <Status value={s.status} label={SHIPMENT_LABEL[s.status] ?? s.status} />
              {s.exceptionStatus && <> <Status value={s.exceptionStatus} label={SHIPMENT_LABEL[s.exceptionStatus] ?? s.exceptionStatus} /></>}
            </p>
            {s.awb && s.carrier === 'SIMULATOR' && s.direction === 'OUTBOUND' && s.status !== 'DELIVERED' && can('simulator.use') && <CourierSimulator awb={s.awb} direction="OUTBOUND" />}
            <details>
              <summary>Tracking events ({s.events.length})</summary>
              <Timeline entries={s.events.map((e, i) => ({ key: `${e.eventAt}-${i}`, title: `${SHIPMENT_LABEL[e.status] ?? e.status} (${e.providerStatus})`, detail: [e.description, e.location].filter(Boolean).join(' · '), at: e.eventAt }))} />
            </details>
          </article>
        ))}
        {o.returns.length > 0 && (
          <>
            <h2>Returns</h2>
            <ul className="rows compact">
              {o.returns.map((r) => (
                <li key={r.returnNo}>
                  <Link className="row-link" to="/admin/returns/$returnNo" params={{ returnNo: r.returnNo }}>
                    <span className="row-main"><Code>{r.returnNo}</Code></span>
                    <Status value={r.status} label={humanize(r.status)} />
                    <Money value={r.estimatedRefund} />
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
        {o.refunds.length > 0 && (
          <>
            <h2>Refunds</h2>
            <ul className="rows compact">
              {o.refunds.map((r) => (
                <li key={r.refundNo}>
                  <Link className="row-link" to="/admin/refunds/$refundNo" params={{ refundNo: r.refundNo }}>
                    <span className="row-main"><Code>{r.refundNo}</Code><span className="small muted">{humanize(r.sourceType)}</span></span>
                    <Status value={r.status} label={REFUND_LABEL[r.status] ?? r.status} />
                    <Money value={r.amount} />
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      <aside className="wb-rail">
        <h2>Order history</h2>
        <Timeline entries={[...o.timeline].reverse().map((t, i) => ({ key: `${t.at}-${i}`, title: ORDER_LABEL[t.to] ?? t.to, detail: t.note, at: t.at }))} />
      </aside>
    </section>
  );
}

/** Hand an order's unshipped items to the courier. Shown only while something is left to ship. */
function ShipPanel({ order }: { order: OrderDetail }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [awb, setAwb] = useState('');
  const left = order.items.reduce((a, i) => a + (i.qty.ordered - i.qty.shipped - i.qty.cancelled), 0);
  const paid = Number(order.payment.paid) > 0 || order.payment.methods.some((m) => m.method === 'COD');
  // The key changes once a shipment exists, so each press ships once but the next shipment is a new request.
  const [key, setKey] = useState(() => newKey());
  const ship = useMutation({
    mutationFn: () => api<OrderDetail>(`/admin/orders/${order.orderNo}/shipments`, { method: 'POST', idempotencyKey: key, body: awb.trim() ? { awb: awb.trim() } : {} }),
    onSuccess: async (o) => {
      await qc.invalidateQueries({ queryKey: ['admin'] });
      setAwb('');
      setKey(newKey());
      toast(`Shipment ${o.shipments.at(-1)?.awb ?? ''} created. The customer has been emailed.`);
    },
  });
  if (left === 0 || order.status === 'CANCELLED') return null;
  if (!paid) return <Note tone="warn"><p>Waiting for payment. This order can be shipped once the customer has paid.</p></Note>;
  const awbOk = awb.trim() === '' || /^[A-Za-z0-9-]{6,30}$/.test(awb.trim());
  return (
    <div className="panel">
      <h2>Ship {left} {left === 1 ? 'unit' : 'units'}</h2>
      <p className="small muted">Creates the shipment and emails the customer. Leave the tracking number empty to use the built-in test courier.</p>
      <form onSubmit={(e) => { e.preventDefault(); if (awbOk) ship.mutate(); }}>
        <Field label="Courier tracking number (optional)" htmlFor="ship-awb" error={!awbOk ? 'Tracking numbers are 6–30 letters, digits or dashes.' : undefined}>
          <input id="ship-awb" value={awb} onChange={(e) => setAwb(code(e.target.value, 30))} autoComplete="off" />
        </Field>
        <ErrorNote error={ship.error} />
        <Button type="submit" busy={ship.isPending} disabled={!awbOk}>Ship order</Button>
      </form>
    </div>
  );
}
