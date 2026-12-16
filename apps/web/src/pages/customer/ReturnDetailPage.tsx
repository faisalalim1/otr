import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { api, newKey } from '../../lib/api.js';
import { formatDate, REFUND_LABEL, refundExpectedBy } from '../../lib/format.js';
import { returnProgress } from '../../lib/progress.js';
import type { ReturnDetail } from '../../lib/types.js';
import { Button, Code, Dialog, ErrorNote, Field, Loading, Money, Note, RoutingStrip, Status, Timeline, usePageTitle, useToast } from '../../components/ui.js';

const NEXT_STEP: Record<string, string> = {
  REQUESTED: "We're checking your request.",
  PENDING_REVIEW: 'Our team is reviewing your request. This usually takes less than a day.',
  APPROVED: 'Approved.',
  PICKUP_SCHEDULED: 'Keep the item packed and ready for the courier.',
  PICKUP_FAILED: "The courier couldn't collect it. They'll try again on the next working day.",
  PICKED_UP: "The courier has it. We'll check it when it reaches our warehouse.",
  RECEIVED: "It's at our warehouse. We're checking the item.",
  INSPECTED: "We've checked the item.",
  REFUND_PENDING: "Your refund has started. Banks usually take 5–7 working days.",
  COMPLETED: 'Your refund is complete.',
};

export function ReturnDetailPage() {
  const { returnNo } = useParams({ from: '/shell/returns/$returnNo' });
  const q = useQuery({ queryKey: ['me', 'return', returnNo], queryFn: () => api<ReturnDetail>(`/me/returns/${returnNo}`), refetchInterval: 15_000 });
  const [cancelOpen, setCancelOpen] = useState(false);
  usePageTitle(`Return ${returnNo}`);

  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorNote error={q.error} />;
  const r = q.data;
  const p = returnProgress(r.status, r.method, r.timeline);
  const pickup = r.pickups[0];
  const stopNote = r.status === 'REJECTED' ? r.rejectionReason : r.status === 'CANCELLED' ? r.cancelReason : null;

  return (
    <section className="detail">
      <header className="detail-head">
        <p className="crumb"><Link to="/returns">My returns</Link></p>
        <h1>Return <Code>{r.returnNo}</Code></h1>
        <p className="muted">For order <Link to="/orders/$orderNo" params={{ orderNo: r.orderNo }}>{r.orderNo}</Link> · requested {formatDate(r.requestedAt)}</p>
      </header>

      <RoutingStrip steps={p.steps} current={p.current} stopped={p.stopped} />

      {stopNote && <Note tone="warn"><p>{stopNote}</p></Note>}
      {!p.stopped && NEXT_STEP[r.status] && (
        <Note tone={r.status === 'COMPLETED' ? 'good' : 'info'}>
          <p>{r.status === 'APPROVED' && r.method === 'SELF_SHIP' ? `Pack the item, write ${r.returnNo} on the parcel, and post it to our returns warehouse.` : r.status === 'APPROVED' ? "We're booking a courier pickup. You'll get the date by email." : NEXT_STEP[r.status]}</p>
        </Note>
      )}

      {pickup && (
        <>
          <h2>Pickup</h2>
          <p>
            <Status value={pickup.status} label={pickup.status === 'SCHEDULED' ? `Booked for ${pickup.scheduledFor ? formatDate(pickup.scheduledFor) : 'soon'}` : pickup.status === 'PICKED_UP' ? 'Collected' : pickup.status === 'CANCELLED' ? 'Cancelled' : pickup.status === 'FAILED' ? 'Unsuccessful' : 'Booking'} />
            {pickup.awb && <> Tracking <Code>{pickup.awb}</Code></>}
            {pickup.attempts > 1 && <span className="small muted"> · attempt {pickup.attempts}</span>}
          </p>
          {r.pickupAddress && <p className="small muted">From {r.pickupAddress.line1}, {r.pickupAddress.city} {r.pickupAddress.pincode}</p>}
        </>
      )}

      <h2>Items</h2>
      <table className="table">
        <thead><tr><th>Item</th><th>Reason</th><th className="num">Qty</th><th className="num">Refund</th></tr></thead>
        <tbody>
          {r.items.map((i) => (
            <tr key={i.id}>
              <td>{i.name}{i.inspectionResult === 'FAIL' && <span className="small field-error"> · didn't pass our check</span>}</td>
              <td className="small">{i.reasonLabel}</td>
              <td className="num">{i.quantityApproved !== null && i.quantityApproved < i.quantityRequested ? `${i.quantityApproved} of ${i.quantityRequested}` : i.quantityRequested}</td>
              <td className="num">{i.refundAmount ? <Money value={i.refundAmount} /> : <span className="muted small">after check</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Refund</h2>
      {r.refund ? (
        <p>
          <Money value={r.refund.amount} strong /> <Status value={r.refund.status} label={REFUND_LABEL[r.refund.status] ?? r.refund.status} />
          <span className="small muted"> · <Code>{r.refund.refundNo}</Code></span>
          {refundExpectedBy(r.refund) && <span className="small muted"> · expected in your account by {refundExpectedBy(r.refund)}</span>}
        </p>
      ) : (
        <p className="muted">Estimated <Money value={r.estimatedRefund} />. The final amount is confirmed after we check the item.</p>
      )}

      <h2>History</h2>
      <Timeline entries={collapse(r.timeline).reverse().map((t, i) => ({ key: `${t.at}-${i}`, title: t.label, detail: t.note, at: t.at }))} />

      {r.canCancel && (
        <div className="actions">
          <Button variant="secondary" onClick={() => setCancelOpen(true)}>Cancel return</Button>
        </div>
      )}
      <Dialog open={cancelOpen} onClose={() => setCancelOpen(false)} title="Cancel this return?">
        <CancelReturn ret={r} onDone={() => setCancelOpen(false)} />
      </Dialog>
    </section>
  );
}

function CancelReturn({ ret, onDone }: { ret: ReturnDetail; onDone: () => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const toast = useToast();
  const idempotencyKey = useMemo(() => newKey(), []);
  const m = useMutation({
    mutationFn: () => api(`/me/returns/${ret.returnNo}/cancel`, { method: 'POST', idempotencyKey, ifMatch: ret.version, body: reason.trim() ? { reason: reason.trim() } : {} }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['me'] });
      toast('Return cancelled.');
      onDone();
    },
  });
  return (
    <form onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
      <p>{ret.pickups[0]?.status === 'SCHEDULED' ? "We'll cancel the courier pickup too." : 'You can still return the item later, within its return window.'}</p>
      <Field label="Reason (optional)" htmlFor="cr-reason">
        <input id="cr-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="For example: decided to keep it" />
      </Field>
      <ErrorNote error={m.error} />
      <div className="actions">
        <Button type="submit" variant="danger" busy={m.isPending}>Cancel return</Button>
        <Button type="button" variant="quiet" onClick={onDone}>Keep my return</Button>
      </div>
    </form>
  );
}

/** Customers see one entry per label they understand (three internal warehouse steps read as one). */
function collapse(t: ReturnDetail['timeline']) {
  return t.filter((e, i) => i === 0 || e.label !== t[i - 1]!.label);
}
