import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { api, ApiError, newKey } from '../../lib/api.js';
import { useAuth } from '../../lib/auth.js';
import { formatDate, formatDateTime, humanize, REFUND_LABEL } from '../../lib/format.js';
import type { ReturnDetail, ReturnNote } from '../../lib/types.js';
import { AuthImage, Button, Code, ErrorNote, Field, KV, Loading, Money, Note, Status, Timeline, usePageTitle, When } from '../../components/ui.js';
import { CourierSimulator } from '../../components/CourierSimulator.js';

const REJECT_REASONS = [
  ['OUTSIDE_POLICY', 'Outside return policy'],
  ['EVIDENCE_INSUFFICIENT', 'Photos don\'t show the problem'],
  ['ITEM_USED', 'Item has been used'],
  ['SUSPECTED_ABUSE', 'Suspected misuse'],
  ['OTHER', 'Other'],
] as const;
const CONDITIONS = ['NEW', 'GOOD', 'DAMAGED', 'USED', 'WRONG_ITEM', 'MISSING_PARTS'] as const;

export function AdminReturnPage() {
  const { returnNo } = useParams({ from: '/shell/admin/returns/$returnNo' });
  const { can } = useAuth();
  usePageTitle(`Return ${returnNo}`);
  const q = useQuery({ queryKey: ['admin', 'return', returnNo], queryFn: () => api<ReturnDetail>(`/admin/returns/${returnNo}`), refetchInterval: 5_000 });

  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorNote error={q.error} />;
  const r = q.data;
  const pickup = r.pickups[0];

  return (
    <section className="workbench">
      <div className="wb-main">
        <header className="detail-head">
          <p className="crumb"><Link to="/admin/returns">Returns</Link></p>
          <h1>Return <Code>{r.returnNo}</Code> <Status value={r.status} label={humanize(r.status)} /></h1>
          <p className="muted">
            Order <Link to="/admin/orders/$orderNo" params={{ orderNo: r.orderNo }}>{r.orderNo}</Link> · {r.method === 'PICKUP' ? 'Courier pickup' : 'Customer self-ship'} · version {r.version}
          </p>
        </header>

        <KV
          rows={[
            ['Customer', r.customer ? `${r.customer.name} (${r.customer.email})` : '—'],
            ['Pickup address', r.pickupAddress ? `${r.pickupAddress.line1}, ${r.pickupAddress.city} ${r.pickupAddress.pincode}` : 'Self-ship'],
            ['Estimated refund', <Money key="m" value={r.estimatedRefund} />],
            ['Decision note', r.decisionNote ?? r.rejectionReason ?? r.cancelReason ?? '—'],
          ]}
        />

        <h2>Items</h2>
        <table className="table">
          <thead><tr><th>Item</th><th>Reason</th><th className="num">Requested</th><th className="num">Approved</th><th className="num">Received</th><th>Check</th><th className="num">Refund</th></tr></thead>
          <tbody>
            {r.items.map((i) => (
              <tr key={i.id}>
                <td>
                  {i.name}<br /><span className="small muted">{i.sku}</span>
                  {i.comment && <p className="small quote">“{i.comment}”</p>}
                  {i.evidence.length > 0 && <div className="thumbs">{i.evidence.map((e) => <AuthImage key={e.fileId} src={e.url} alt={`Photo of ${i.name}`} />)}</div>}
                </td>
                <td className="small">{i.reasonLabel}</td>
                <td className="num">{i.quantityRequested}</td>
                <td className="num">{i.quantityApproved ?? '—'}</td>
                <td className="num">{i.quantityReceived ?? '—'}{i.receiptNote && <span className="small muted"><br />{i.receiptNote}</span>}</td>
                <td className="small">{i.inspectionResult ? <><Status value={i.inspectionResult} label={i.inspectionResult === 'PASS' ? 'Pass' : 'Fail'} /> {i.conditionCode && humanize(i.conditionCode)}</> : '—'}</td>
                <td className="num">{i.refundAmount ? <Money value={i.refundAmount} /> : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>

        {r.status === 'PENDING_REVIEW' && can('returns.review') && <ReviewPanel ret={r} />}
        {['PICKED_UP', 'PICKUP_SCHEDULED'].includes(r.status) || (r.status === 'APPROVED' && r.method === 'SELF_SHIP')
          ? can('returns.receive') && <ReceiptPanel ret={r} />
          : null}
        {r.status === 'RECEIVED' && can('returns.inspect') && <InspectionPanel ret={r} />}

        {r.method === 'PICKUP' && (
          <>
            <h2>Pickup</h2>
            {!pickup && r.status === 'APPROVED' && <Note tone="warn">Pickup not booked yet. It's booked automatically within seconds of approval.</Note>}
            {pickup && (
              <KV
                rows={[
                  ['Status', <Status key="s" value={pickup.status} label={humanize(pickup.status)} />],
                  ['Courier', `${pickup.provider}${pickup.providerRef ? ` · ${pickup.providerRef}` : ''}`],
                  ['AWB', pickup.awb ? <Code key="a">{pickup.awb}</Code> : '—'],
                  ['Scheduled', pickup.scheduledFor ? formatDate(pickup.scheduledFor) : '—'],
                  ['Attempts', String(pickup.attempts)],
                  ['Last error', pickup.lastError ?? '—'],
                ]}
              />
            )}
            {r.status === 'APPROVED' && can('pickups.manage') && <RetryPickup returnNo={r.returnNo} />}
            {pickup?.awb && pickup.provider === 'SIMULATOR' && ['SCHEDULED', 'PICKED_UP'].includes(pickup.status) && can('simulator.use') && (
              <CourierSimulator awb={pickup.awb} direction="RETURN" />
            )}
          </>
        )}

        {r.refund && (
          <>
            <h2>Refund</h2>
            <p>
              <Link to="/admin/refunds/$refundNo" params={{ refundNo: r.refund.refundNo }}><Code>{r.refund.refundNo}</Code></Link>{' '}
              <Money value={r.refund.amount} strong /> <Status value={r.refund.status} label={REFUND_LABEL[r.refund.status] ?? r.refund.status} />
            </p>
            {r.refund.failureReason && <Note tone="bad">{r.refund.failureReason}</Note>}
          </>
        )}
      </div>

      <aside className="wb-rail">
        <h2>History</h2>
        <Timeline
          entries={[...r.timeline].reverse().map((t, i) => ({
            key: `${t.at}-${i}`,
            title: humanize(t.to),
            detail: <>{t.actor.toLowerCase()}{t.note ? ` · ${t.note}` : ''}</>,
            at: t.at,
          }))}
        />
        <p className="small muted">Requested <When iso={r.requestedAt} /></p>
        <NotesPanel returnNo={r.returnNo} />
      </aside>
    </section>
  );
}

function useAction<T>(returnNo: string, fn: () => Promise<T>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin'] }),
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'VERSION_CONFLICT') void qc.invalidateQueries({ queryKey: ['admin', 'return', returnNo] });
    },
  });
}

function ReviewPanel({ ret }: { ret: ReturnDetail }) {
  const [qty, setQty] = useState<Record<string, number>>(() => Object.fromEntries(ret.items.map((i) => [i.id, i.quantityRequested])));
  const [note, setNote] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [reasonCode, setReasonCode] = useState<string>('OUTSIDE_POLICY');
  const [comment, setComment] = useState('');
  const approve = useAction(ret.returnNo, () =>
    api(`/admin/returns/${ret.returnNo}/approve`, {
      method: 'POST',
      ifMatch: ret.version,
      body: { ...(note.trim() ? { note: note.trim() } : {}), items: ret.items.map((i) => ({ returnItemId: i.id, quantityApproved: qty[i.id] ?? i.quantityRequested })) },
    }),
  );
  const reject = useAction(ret.returnNo, () => api(`/admin/returns/${ret.returnNo}/reject`, { method: 'POST', ifMatch: ret.version, body: { reasonCode, comment } }));
  const partial = ret.items.some((i) => (qty[i.id] ?? i.quantityRequested) < i.quantityRequested);
  const fields = reject.error instanceof ApiError ? reject.error.fields : {};

  return (
    <div className="panel">
      <h2>Decision</h2>
      {!rejecting ? (
        <form onSubmit={(e) => { e.preventDefault(); approve.mutate(); }}>
          <div className="grid-3">
            {ret.items.map((i) => (
              <Field key={i.id} label={`Approve units: ${i.name}`} htmlFor={`aq-${i.id}`}>
                <input id={`aq-${i.id}`} type="number" min={0} max={i.quantityRequested} value={qty[i.id]} onChange={(e) => setQty({ ...qty, [i.id]: Math.max(0, Math.min(i.quantityRequested, Number(e.target.value) || 0)) })} />
              </Field>
            ))}
          </div>
          <Field label="Note (optional)" htmlFor="ap-note">
            <input id="ap-note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <ErrorNote error={approve.error} />
          <div className="actions">
            <Button type="submit" busy={approve.isPending}>{partial ? 'Approve part of return' : 'Approve return'}</Button>
            <Button type="button" variant="secondary" onClick={() => setRejecting(true)}>Reject…</Button>
          </div>
        </form>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); reject.mutate(); }}>
          <Field label="Reason" htmlFor="rj-code">
            <select id="rj-code" value={reasonCode} onChange={(e) => setReasonCode(e.target.value)}>
              {REJECT_REASONS.map(([c, l]) => <option key={c} value={c}>{l}</option>)}
            </select>
          </Field>
          <Field label="Message to the customer" htmlFor="rj-comment" error={fields.comment} hint="The customer sees this message.">
            <textarea id="rj-comment" rows={3} value={comment} maxLength={500} onChange={(e) => setComment(e.target.value)} />
          </Field>
          <ErrorNote error={reject.error} />
          <div className="actions">
            <Button type="submit" variant="danger" busy={reject.isPending} disabled={comment.trim().length < 3}>Reject return</Button>
            <Button type="button" variant="quiet" onClick={() => setRejecting(false)}>Back</Button>
          </div>
        </form>
      )}
    </div>
  );
}

function ReceiptPanel({ ret }: { ret: ReturnDetail }) {
  const pending = ret.items.filter((i) => i.quantityReceived === null);
  const [qty, setQty] = useState<Record<string, number>>(() => Object.fromEntries(pending.map((i) => [i.id, i.quantityApproved ?? i.quantityRequested])));
  const [note, setNote] = useState<Record<string, string>>({});
  const key = useMemo(() => newKey(), []);
  const m = useAction(ret.returnNo, () =>
    api(`/admin/returns/${ret.returnNo}/receipt`, {
      method: 'POST',
      idempotencyKey: key,
      body: { items: pending.map((i) => ({ returnItemId: i.id, quantityReceived: qty[i.id] ?? 0, ...(note[i.id]?.trim() ? { note: note[i.id]!.trim() } : {}) })) },
    }),
  );
  if (!pending.length) return null;
  return (
    <div className="panel">
      <h2>Record receipt</h2>
      <p className="small muted">Count what's in the parcel. Fewer units than approved are recorded as a discrepancy.</p>
      <form onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {pending.map((i) => {
          const approved = i.quantityApproved ?? i.quantityRequested;
          return (
            <div key={i.id} className="grid-2">
              <Field label={`${i.name}: units received (approved ${approved})`} htmlFor={`rq-${i.id}`}>
                <input id={`rq-${i.id}`} type="number" min={0} max={approved} value={qty[i.id]} onChange={(e) => setQty({ ...qty, [i.id]: Math.max(0, Math.min(approved, Number(e.target.value) || 0)) })} />
              </Field>
              <Field label="Note (optional)" htmlFor={`rn-${i.id}`}>
                <input id={`rn-${i.id}`} value={note[i.id] ?? ''} onChange={(e) => setNote({ ...note, [i.id]: e.target.value })} />
              </Field>
            </div>
          );
        })}
        <ErrorNote error={m.error} />
        <Button type="submit" busy={m.isPending}>Record receipt</Button>
      </form>
    </div>
  );
}

function InspectionPanel({ ret }: { ret: ReturnDetail }) {
  const pending = ret.items.filter((i) => i.inspectionResult === null);
  const [result, setResult] = useState<Record<string, 'PASS' | 'FAIL'>>(() => Object.fromEntries(pending.map((i) => [i.id, 'PASS'])));
  const [cond, setCond] = useState<Record<string, string>>(() => Object.fromEntries(pending.map((i) => [i.id, 'GOOD'])));
  const [notes, setNotes] = useState<Record<string, string>>({});
  const key = useMemo(() => newKey(), []);
  const m = useAction(ret.returnNo, () =>
    api(`/admin/returns/${ret.returnNo}/inspection`, {
      method: 'POST',
      idempotencyKey: key,
      body: { items: pending.map((i) => ({ returnItemId: i.id, result: result[i.id], conditionCode: cond[i.id], ...(notes[i.id]?.trim() ? { notes: notes[i.id]!.trim() } : {}) })) },
    }),
  );
  return (
    <div className="panel">
      <h2>Inspect items</h2>
      <p className="small muted">Pass starts the refund for the units received. Fail closes the return with no refund.</p>
      <form onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        {pending.map((i) => (
          <fieldset key={i.id} className="inspect">
            <legend>{i.name} · {i.quantityReceived} received</legend>
            <div className="seg" role="radiogroup" aria-label={`Result for ${i.name}`}>
              {(['PASS', 'FAIL'] as const).map((v) => (
                <label key={v} className={result[i.id] === v ? 'on' : ''}>
                  <input type="radio" name={`res-${i.id}`} checked={result[i.id] === v} onChange={() => { setResult({ ...result, [i.id]: v }); setCond({ ...cond, [i.id]: v === 'PASS' ? 'GOOD' : 'USED' }); }} />
                  {v === 'PASS' ? 'Pass' : 'Fail'}
                </label>
              ))}
            </div>
            <div className="grid-2">
              <Field label="Condition" htmlFor={`ic-${i.id}`}>
                <select id={`ic-${i.id}`} value={cond[i.id]} onChange={(e) => setCond({ ...cond, [i.id]: e.target.value })}>
                  {CONDITIONS.map((c) => <option key={c} value={c}>{humanize(c)}</option>)}
                </select>
              </Field>
              <Field label="Notes (optional)" htmlFor={`in-${i.id}`}>
                <input id={`in-${i.id}`} value={notes[i.id] ?? ''} onChange={(e) => setNotes({ ...notes, [i.id]: e.target.value })} />
              </Field>
            </div>
          </fieldset>
        ))}
        <ErrorNote error={m.error} />
        <Button type="submit" busy={m.isPending}>Save inspection</Button>
      </form>
    </div>
  );
}

function RetryPickup({ returnNo }: { returnNo: string }) {
  const m = useAction(returnNo, () => api(`/admin/returns/${returnNo}/pickup/retry`, { method: 'POST' }));
  return (
    <div className="actions">
      <Button variant="secondary" onClick={() => m.mutate()} busy={m.isPending}>Retry pickup booking</Button>
      <ErrorNote error={m.error} />
    </div>
  );
}

/** Notes between staff about a return. Customers never see these. */
function NotesPanel({ returnNo }: { returnNo: string }) {
  const qc = useQueryClient();
  const [text, setText] = useState('');
  // A new key per note: resending the same note (double click, flaky network) adds it once.
  const [key, setKey] = useState(() => newKey());
  const q = useQuery({ queryKey: ['admin', 'return-notes', returnNo], queryFn: () => api<ReturnNote[]>(`/admin/returns/${returnNo}/notes`), refetchInterval: 20_000 });
  const add = useMutation({
    mutationFn: () => api<ReturnNote[]>(`/admin/returns/${returnNo}/notes`, { method: 'POST', idempotencyKey: key, body: { body: text.trim() } }),
    onSuccess: (notes) => {
      qc.setQueryData(['admin', 'return-notes', returnNo], notes);
      setText('');
      setKey(newKey());
    },
  });
  const fieldError = add.error instanceof ApiError ? add.error.fields.body : undefined;
  return (
    <div className="notes">
      <h2>Internal notes</h2>
      <p className="small muted">Only staff can see these.</p>
      <form onSubmit={(e) => { e.preventDefault(); if (text.trim()) add.mutate(); }}>
        <Field label="Add a note" htmlFor="note-body" error={fieldError}>
          <textarea id="note-body" rows={3} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} placeholder="For example: customer called, sending new photos" />
        </Field>
        {add.error && !fieldError && <ErrorNote error={add.error} />}
        <Button type="submit" variant="secondary" busy={add.isPending} disabled={!text.trim()}>Add note</Button>
      </form>
      <ErrorNote error={q.error} />
      {q.data && q.data.length === 0 && <p className="small muted notes-empty">No notes yet.</p>}
      {q.data && q.data.length > 0 && (
        <ul className="notes-list">
          {q.data.map((n) => (
            <li key={n.id}>
              <p className="note-body">{n.body}</p>
              <p className="small muted">{n.authorName} · {humanize(n.authorRole)} · {formatDateTime(n.createdAt)}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
