import { useMutation } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { api, ApiError } from '../lib/api.js';
import { formatDate, ORDER_LABEL, SHIPMENT_LABEL } from '../lib/format.js';
import { ORDER_STEPS, orderProgress, orderStatusView } from '../lib/progress.js';
import { code } from '../lib/inputs.js';
import type { PublicTracking } from '../lib/types.js';
import { Button, Code, ErrorNote, Field, Note, RoutingStrip, Status, Timeline, usePageTitle, When } from '../components/ui.js';

const Schema = z.object({
  orderNo: z.string().trim().min(3, 'Enter your order number, like ORD-10001.').max(30, 'That order number is too long.').regex(/^[A-Za-z0-9-]+$/, 'Order numbers use letters, digits and dashes only.'),
  email: z.string().trim().email('Enter the email address used for the order.'),
});
type Form = z.infer<typeof Schema>;

/** Track an order without signing in: order number plus the email it was placed with. */
export function TrackPage() {
  usePageTitle('Track an order');
  const { register, handleSubmit, formState } = useForm<Form>({ resolver: zodResolver(Schema), mode: 'onTouched' });
  const orderField = register('orderNo');
  const lookup = useMutation({ mutationFn: (v: Form) => api<PublicTracking>('/public/track', { method: 'POST', body: v }) });
  const o = lookup.data;
  const fieldErrors = lookup.error instanceof ApiError ? lookup.error.fields : {};

  return (
    <main className="track">
      <div className="track-card">
        <p className="login-brand">
          <span className="login-mark" aria-hidden="true" />
          Orders &amp; Returns
        </p>
        <h1>Track an order</h1>
        <p className="muted">No account needed. Use the order number and email from your confirmation.</p>
        <form onSubmit={handleSubmit((v) => lookup.mutate(v))} noValidate className="track-form">
          <Field label="Order number" htmlFor="t-order" error={formState.errors.orderNo?.message ?? fieldErrors.orderNo}>
            <input id="t-order" autoComplete="off" autoCapitalize="characters" placeholder="ORD-10001" {...orderField} onChange={(e) => { e.target.value = code(e.target.value, 30); return orderField.onChange(e); }} />
          </Field>
          <Field label="Email" htmlFor="t-email" error={formState.errors.email?.message ?? fieldErrors.email}>
            <input id="t-email" type="email" autoComplete="email" placeholder="you@example.com" {...register('email')} />
          </Field>
          <Button type="submit" busy={lookup.isPending}>Track order</Button>
        </form>
        {lookup.isError && Object.keys(fieldErrors).length === 0 && <ErrorNote error={lookup.error} />}

        {o && <TrackingResult order={o} />}

        <p className="small muted track-foot">
          Want to return an item or see a refund? <Link to="/login">Sign in</Link>
        </p>
      </div>
    </main>
  );
}

function TrackingResult({ order: o }: { order: PublicTracking }) {
  const view = orderStatusView(o.status, o.pendingPayment, ORDER_LABEL);
  const progress = orderProgress(o.status, o.pendingPayment);
  return (
    <section className="track-result" aria-live="polite">
      <h2>Order <Code>{o.orderNo}</Code> <Status value={view.value} label={view.label} /></h2>
      <p className="muted small">Placed {formatDate(o.placedAt)} · delivering to {o.deliverTo.city}</p>
      <RoutingStrip steps={ORDER_STEPS} current={progress.current} stopped={progress.stopped} />
      {o.pendingPayment && <Note tone="warn"><p>This order hasn't been paid yet. Sign in to pay for it.</p></Note>}
      {o.shipments.length === 0 && <p className="muted">We're packing your order. Tracking appears here once it ships.</p>}
      {o.shipments.map((s, i) => {
        const latest = s.events[0];
        return (
          <article key={s.awb ?? i} className="shipment">
            <p>
              <strong>{o.shipments.length > 1 ? `Package ${i + 1} of ${o.shipments.length}` : 'Package'}</strong>
              {' · '}
              <Status value={s.status} label={SHIPMENT_LABEL[s.status] ?? s.status} />
              {s.exceptionStatus && <> <Status value={s.exceptionStatus} label={SHIPMENT_LABEL[s.exceptionStatus] ?? s.exceptionStatus} /></>}
            </p>
            <p className="small muted">
              Tracking <Code>{s.awb ?? '—'}</Code>
              {s.deliveredAt ? <> · Delivered <When iso={s.deliveredAt} /></> : s.eta ? <> · Expected by {formatDate(s.eta)}</> : null}
            </p>
            <p className="small">{s.items.map((x) => `${x.name} × ${x.quantity}`).join(', ')}</p>
            {latest && (
              <p className="latest">
                <span className="latest-label">Latest</span> {latest.description ?? SHIPMENT_LABEL[latest.status] ?? latest.status}
                {latest.location ? `, ${latest.location}` : ''} · <When iso={latest.eventAt} />
              </p>
            )}
            <details>
              <summary>Tracking history ({s.events.length})</summary>
              <Timeline entries={s.events.map((e, n) => ({ key: `${e.eventAt}-${n}`, title: e.description ?? SHIPMENT_LABEL[e.status] ?? e.status, detail: e.location, at: e.eventAt }))} />
            </details>
          </article>
        );
      })}
    </section>
  );
}
