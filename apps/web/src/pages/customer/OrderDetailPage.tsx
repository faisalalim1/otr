import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { api, ApiError, newKey } from '../../lib/api.js';
import { formatDate, formatMoney, ORDER_LABEL, REFUND_LABEL, refundExpectedBy, SHIPMENT_LABEL } from '../../lib/format.js';
import { ORDER_STEPS, orderProgress, orderStatusView } from '../../lib/progress.js';
import type { OrderDetail, Shipment } from '../../lib/types.js';
import { Button, Code, Dialog, ErrorNote, Field, Loading, Money, Note, RoutingStrip, Status, Timeline, usePageTitle, useToast, When } from '../../components/ui.js';
import { payWithRazorpay } from '../../lib/razorpay.js';

export function OrderDetailPage() {
  const { orderNo } = useParams({ from: '/shell/orders/$orderNo' });
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['me', 'order', orderNo], queryFn: () => api<OrderDetail>(`/me/orders/${orderNo}`) });
  const [cancelOpen, setCancelOpen] = useState(false);
  const toast = useToast();
  usePageTitle(`Order ${orderNo}`);

  const pay = useMutation({
    mutationFn: async () => {
      const start = await api<{ provider: string; paid: boolean; keyId?: string; razorpayOrderId?: string; amountPaise?: number; prefill?: { name: string; email: string } }>(`/me/orders/${orderNo}/pay`, { method: 'POST' });
      if (start.provider === 'RAZORPAY' && !start.paid) {
        const result = await payWithRazorpay({ keyId: start.keyId!, orderId: start.razorpayOrderId!, amountPaise: start.amountPaise!, orderNo, prefill: start.prefill! });
        await api(`/me/orders/${orderNo}/pay/verify`, { method: 'POST', body: result });
      }
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['me'] });
      toast('Payment received. Thank you.');
    },
  });

  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorNote error={q.error} />;
  const o = q.data;
  const progress = orderProgress(o.status, o.payment.pendingPayment);
  const view = orderStatusView(o.status, o.payment.pendingPayment, ORDER_LABEL);
  const canReturn = o.items.some((i) => i.qty.delivered - i.qty.inReturn - i.qty.returned > 0 && i.isReturnable);
  const canCancel = o.items.some((i) => i.cancellableQty > 0);

  return (
    <section className="detail">
      <header className="detail-head">
        <p className="crumb"><Link to="/orders">My orders</Link></p>
        <h1>Order <Code>{o.orderNo}</Code></h1>
        <p className="muted">Placed {formatDate(o.placedAt)} · <Status value={view.value} label={view.label} /></p>
      </header>

      <RoutingStrip steps={ORDER_STEPS} current={progress.current} stopped={progress.stopped} />

      {o.payment.pendingPayment && (
        <Note tone="warn">
          <p>This order hasn't been paid yet.</p>
          <Button onClick={() => pay.mutate()} busy={pay.isPending}>Pay {formatMoney(o.payment.amountDue)}</Button>
          <ErrorNote error={pay.error} />
        </Note>
      )}

      {o.payment.cashOnDelivery && o.payment.paid === '0.00' && o.status !== 'CANCELLED' && (
        <Note><p>Cash on delivery: please keep {formatMoney(o.totals.grandTotal)} ready when your order arrives.</p></Note>
      )}
      <div className="actions">
        {canReturn && (
          <Link to="/orders/$orderNo/return" params={{ orderNo }} className="btn btn-primary">Return items</Link>
        )}
        {canCancel && (
          <Button variant="secondary" onClick={() => setCancelOpen(true)}>Cancel items</Button>
        )}
      </div>

      <h2>Shipments</h2>
      {o.shipments.length === 0 && <p className="muted">We're packing your order. Tracking appears here once it ships.</p>}
      {o.shipments.map((s, i) => (
        <ShipmentBlock key={s.id} shipment={s} index={i} total={o.shipments.length} items={o.items} />
      ))}

      <h2>Items</h2>
      <table className="table">
        <thead>
          <tr><th>Item</th><th className="num">Qty</th><th className="num">Total</th><th>Status</th></tr>
        </thead>
        <tbody>
          {o.items.map((i) => (
            <tr key={i.id}>
              <td>
                {i.name}
                {!i.isReturnable && <span className="small muted"> · Final sale</span>}
              </td>
              <td className="num">{i.quantity}</td>
              <td className="num"><Money value={i.lineTotal} /></td>
              <td className="small">{itemState(i.qty)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          {o.totals.discount !== '0.00' && <tr><td colSpan={2}>Discount</td><td className="num">−<Money value={o.totals.discount} /></td><td /></tr>}
          {o.totals.shipping !== '0.00' && <tr><td colSpan={2}>Shipping</td><td className="num"><Money value={o.totals.shipping} /></td><td /></tr>}
          <tr className="total"><td colSpan={2}>Total</td><td className="num"><Money value={o.totals.grandTotal} strong /></td><td /></tr>
        </tfoot>
      </table>

      {(o.returns.length > 0 || o.refunds.length > 0) && <h2>Returns and refunds</h2>}
      {o.returns.length > 0 && (
        <ul className="rows compact">
          {o.returns.map((r) => (
            <li key={r.returnNo}>
              <Link to="/returns/$returnNo" params={{ returnNo: r.returnNo }} className="row-link">
                <span className="row-main"><Code>{r.returnNo}</Code><span className="small muted">Requested {formatDate(r.requestedAt)}</span></span>
                <Status value={r.status} label={r.label} />
                <Money value={r.estimatedRefund} />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {o.refunds.length > 0 && (
        <ul className="rows compact">
          {o.refunds.map((r) => (
            <li key={r.refundNo} className="row-static">
              <span className="row-main"><Code>{r.refundNo}</Code><span className="small muted">{r.sourceType === 'CANCELLATION' ? 'For cancelled items' : `For return ${r.returnNo}`}{refundExpectedBy(r) ? ` · expected by ${refundExpectedBy(r)}` : ''}</span></span>
              <Status value={r.status} label={REFUND_LABEL[r.status] ?? r.status} />
              <Money value={r.amount} />
            </li>
          ))}
        </ul>
      )}

      <h2>Delivery address</h2>
      <address className="address">
        {o.shippingAddress.name}<br />
        {o.shippingAddress.line1}{o.shippingAddress.line2 ? `, ${o.shippingAddress.line2}` : ''}<br />
        {o.shippingAddress.city}, {o.shippingAddress.state} {o.shippingAddress.pincode}
      </address>

      <Dialog open={cancelOpen} onClose={() => setCancelOpen(false)} title="Cancel items">
        <CancelForm order={o} onDone={() => setCancelOpen(false)} />
      </Dialog>
    </section>
  );
}

function itemState(q: OrderDetail['items'][number]['qty']) {
  const parts: string[] = [];
  if (q.cancelled) parts.push(`${q.cancelled} cancelled`);
  if (q.returned) parts.push(`${q.returned} returned`);
  if (q.inReturn) parts.push(`${q.inReturn} in a return`);
  const deliveredLeft = q.delivered - q.returned - q.inReturn;
  if (deliveredLeft > 0) parts.push(`${deliveredLeft} delivered`);
  const inTransit = q.shipped - q.delivered;
  if (inTransit > 0) parts.push(`${inTransit} on the way`);
  const notShipped = q.ordered - q.shipped - q.cancelled;
  if (notShipped > 0) parts.push(`${notShipped} not shipped yet`);
  return parts.join(', ');
}

function ShipmentBlock({ shipment: s, index, total, items }: { shipment: Shipment; index: number; total: number; items: OrderDetail['items'] }) {
  const names = s.items.map((x) => {
    const it = items.find((i) => i.id === x.orderItemId);
    return `${it?.name ?? 'Item'} × ${x.quantity}`;
  });
  return (
    <article className="shipment">
      <header>
        <p>
          <strong>{total > 1 ? `Package ${index + 1} of ${total}` : 'Package'}</strong>
          {' · '}
          <Status value={s.status} label={SHIPMENT_LABEL[s.status] ?? s.status} />
          {s.exceptionStatus && <> <Status value={s.exceptionStatus} label={SHIPMENT_LABEL[s.exceptionStatus] ?? s.exceptionStatus} /></>}
        </p>
        <p className="small muted">
          Tracking <Code>{s.awb ?? '—'}</Code>
          {s.deliveredAt ? <> · Delivered <When iso={s.deliveredAt} /></> : s.eta ? <> · Expected by {formatDate(s.eta)}</> : null}
        </p>
        <p className="small">{names.join(', ')}</p>
        {s.events[0] && (
          <p className="latest">
            <span className="latest-label">Latest</span> {s.events[0].description ?? SHIPMENT_LABEL[s.events[0].status] ?? s.events[0].providerStatus}
            {s.events[0].location ? `, ${s.events[0].location}` : ''} · <When iso={s.events[0].eventAt} />
          </p>
        )}
      </header>
      <details>
        <summary>Tracking history ({s.events.length})</summary>
        <Timeline
          entries={s.events.map((e, i) => ({
            key: `${e.eventAt}-${i}`,
            title: e.description ?? SHIPMENT_LABEL[e.status] ?? e.providerStatus,
            detail: e.location,
            at: e.eventAt,
          }))}
        />
      </details>
    </article>
  );
}

function CancelForm({ order, onDone }: { order: OrderDetail; onDone: () => void }) {
  const qc = useQueryClient();
  const cancellable = order.items.filter((i) => i.cancellableQty > 0);
  const [qty, setQty] = useState<Record<string, number>>(() => Object.fromEntries(cancellable.map((i) => [i.id, i.cancellableQty])));
  const [reason, setReason] = useState('');
  const toast = useToast();
  const idempotencyKey = useMemo(() => newKey(), []);
  const m = useMutation({
    mutationFn: () =>
      api<OrderDetail>(`/me/orders/${order.orderNo}/cancel`, {
        method: 'POST',
        idempotencyKey,
        body: { reason, items: Object.entries(qty).filter(([, n]) => n > 0).map(([orderItemId, quantity]) => ({ orderItemId, quantity })) },
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['me'] });
      toast('Items cancelled. Any refund due has started.');
      onDone();
    },
  });
  const chosen = Object.values(qty).reduce((a, b) => a + b, 0);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        m.mutate();
      }}
    >
      <p className="muted">Only items that haven't shipped can be cancelled. Paid items are refunded to your original payment method.</p>
      {cancellable.map((i) => (
        <Field key={i.id} label={`${i.name} (up to ${i.cancellableQty})`} htmlFor={`c-${i.id}`}>
          <input id={`c-${i.id}`} type="number" min={0} max={i.cancellableQty} value={qty[i.id] ?? 0} onChange={(e) => setQty({ ...qty, [i.id]: Math.max(0, Math.min(i.cancellableQty, Number(e.target.value) || 0)) })} />
        </Field>
      ))}
      <Field label="Why are you cancelling?" htmlFor="c-reason" error={m.error instanceof ApiError ? m.error.fields.reason : undefined}>
        <input id="c-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: ordered by mistake" />
      </Field>
      <ErrorNote error={m.error} />
      <div className="actions">
        <Button type="submit" variant="danger" busy={m.isPending} disabled={chosen === 0 || reason.trim().length < 3}>Cancel {chosen} {chosen === 1 ? 'item' : 'items'}</Button>
        <Button type="button" variant="quiet" onClick={onDone}>Keep my order</Button>
      </div>
    </form>
  );
}
