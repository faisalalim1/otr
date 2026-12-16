import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { api, ApiError, newKey, uploadPhoto } from '../../lib/api.js';
import { formatDate, formatMoney } from '../../lib/format.js';
import type { Eligibility, Reason, ReturnDetail } from '../../lib/types.js';
import { Button, Code, ErrorNote, Field, Loading, Note, usePageTitle, useToast } from '../../components/ui.js';

interface Line {
  selected: boolean;
  quantity: number;
  reasonCode: string;
  comment: string;
  photos: Array<{ fileId: string; name: string }>;
}

export function CreateReturnPage() {
  const { orderNo } = useParams({ from: '/shell/orders/$orderNo/return' });
  const navigate = useNavigate();
  const qc = useQueryClient();
  const elig = useQuery({ queryKey: ['me', 'eligibility', orderNo], queryFn: () => api<Eligibility>(`/me/orders/${orderNo}/return-eligibility`) });
  const reasons = useQuery({ queryKey: ['reasons'], queryFn: () => api<Reason[]>('/me/return-reasons'), staleTime: 600_000 });

  const [lines, setLines] = useState<Record<string, Line>>({});
  const [method, setMethod] = useState<'PICKUP' | 'SELF_SHIP'>('PICKUP');
  const [addressId, setAddressId] = useState<string>('');
  // Problems are shown once the customer has tried to submit, not while they are still filling the form in.
  const [tried, setTried] = useState(false);
  const toast = useToast();
  usePageTitle('Return items');
  // One key per form: a double click or a retry after a network blip never creates two returns.
  const idempotencyKey = useMemo(() => newKey(), []);

  const line = (id: string): Line => lines[id] ?? { selected: false, quantity: 1, reasonCode: '', comment: '', photos: [] };
  const update = (id: string, patch: Partial<Line>) => setLines((l) => ({ ...l, [id]: { ...line(id), ...patch } }));

  const submit = useMutation({
    mutationFn: () =>
      api<ReturnDetail>('/me/returns', {
        method: 'POST',
        idempotencyKey,
        body: {
          orderNo,
          method,
          ...(method === 'PICKUP' && addressId ? { pickupAddressId: addressId } : {}),
          items: Object.entries(lines)
            .filter(([, l]) => l.selected)
            .map(([orderItemId, l]) => ({
              orderItemId,
              quantity: l.quantity,
              reasonCode: l.reasonCode,
              ...(l.comment.trim() ? { comment: l.comment.trim() } : {}),
              evidenceFileIds: l.photos.map((p) => p.fileId),
            })),
        },
      }),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: ['me'] });
      toast('Return requested.');
      await navigate({ to: '/returns/$returnNo', params: { returnNo: r.returnNo } });
    },
  });

  if (elig.isPending || reasons.isPending) return <Loading />;
  if (elig.isError) return <ErrorNote error={elig.error} />;
  if (reasons.isError) return <ErrorNote error={reasons.error} />;
  const e = elig.data;
  const reasonList = reasons.data;
  const eligible = e.items.filter((i) => i.eligible);
  const selected = Object.entries(lines).filter(([, l]) => l.selected);
  const defaultAddress = e.addresses.find((a) => a.isDefault) ?? e.addresses[0];
  const chosenAddress = e.addresses.find((a) => a.id === (addressId || defaultAddress?.id));
  const pickupBlocked = method === 'PICKUP' && chosenAddress && !chosenAddress.pickupAvailable;

  const problems: string[] = [];
  for (const [id, l] of selected) {
    const item = e.items.find((i) => i.orderItemId === id)!;
    if (!l.reasonCode) problems.push(`Choose a reason for ${item.name}.`);
    const r = reasonList.find((x) => x.code === l.reasonCode);
    if (r?.evidenceRequired && l.photos.length === 0) problems.push(`Add a photo for ${item.name}.`);
  }
  const estimate = selected.reduce((sum, [id, l]) => sum + Number(e.items.find((i) => i.orderItemId === id)!.estimatedRefundPerUnit) * l.quantity, 0);
  const serverFieldErr = submit.error instanceof ApiError ? submit.error.fields : {};

  return (
    <section className="detail">
      <header className="detail-head">
        <p className="crumb"><Link to="/orders/$orderNo" params={{ orderNo }}>Order {orderNo}</Link></p>
        <h1>Return items</h1>
        <p className="muted">You can return most items within {e.policy.windowDays} days of delivery.</p>
      </header>

      {eligible.length === 0 && <Note tone="warn">Nothing on this order can be returned right now. The reasons are listed below.</Note>}

      <form
        onSubmit={(ev) => {
          ev.preventDefault();
          setTried(true);
          if (!problems.length) submit.mutate();
        }}
      >
        <fieldset className="items">
          <legend>What are you returning?</legend>
          {e.items.map((i) => {
            const l = line(i.orderItemId);
            const reason = reasonList.find((r) => r.code === l.reasonCode);
            return (
              <div key={i.orderItemId} className={`pick${i.eligible ? '' : ' pick-off'}${l.selected ? ' pick-on' : ''}`}>
                <label className="pick-head">
                  <input type="checkbox" disabled={!i.eligible} checked={l.selected} onChange={(ev) => update(i.orderItemId, { selected: ev.target.checked })} />
                  <span>
                    <strong>{i.name}</strong>
                    <span className="small muted">
                      {i.eligible ? <>Return by {formatDate(i.deadline!)} · up to {i.returnableQty}</> : i.message}
                    </span>
                  </span>
                </label>
                {l.selected && (
                  <div className="pick-body">
                    <div className="grid-2">
                      <Field label="Quantity" htmlFor={`q-${i.orderItemId}`}>
                        <select id={`q-${i.orderItemId}`} value={l.quantity} onChange={(ev) => update(i.orderItemId, { quantity: Number(ev.target.value) })}>
                          {Array.from({ length: i.returnableQty }, (_, n) => n + 1).map((n) => <option key={n} value={n}>{n}</option>)}
                        </select>
                      </Field>
                      <Field label="Reason" htmlFor={`r-${i.orderItemId}`} error={tried && !l.reasonCode ? 'Choose a reason.' : undefined}>
                        <select id={`r-${i.orderItemId}`} value={l.reasonCode} onChange={(ev) => update(i.orderItemId, { reasonCode: ev.target.value })}>
                          <option value="">Choose a reason</option>
                          {reasonList.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
                        </select>
                      </Field>
                    </div>
                    <Field label="Anything we should know? (optional)" htmlFor={`m-${i.orderItemId}`}>
                      <textarea id={`m-${i.orderItemId}`} maxLength={500} rows={2} value={l.comment} onChange={(ev) => update(i.orderItemId, { comment: ev.target.value })} />
                    </Field>
                    {reason?.evidenceRequired && (
                      <PhotoPicker photos={l.photos} onChange={(photos) => update(i.orderItemId, { photos })} />
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </fieldset>

        {selected.length > 0 && (
          <fieldset className="method">
            <legend>How will it come back?</legend>
            <label className="radio">
              <input type="radio" name="method" checked={method === 'PICKUP'} onChange={() => setMethod('PICKUP')} />
              <span><strong>Courier pickup</strong><span className="small muted">We book a courier to collect it from you.</span></span>
            </label>
            {method === 'PICKUP' && (
              <Field label="Pickup address" htmlFor="addr" error={serverFieldErr.pickupAddressId}>
                <select id="addr" value={addressId || defaultAddress?.id} onChange={(ev) => setAddressId(ev.target.value)}>
                  {e.addresses.map((a) => <option key={a.id} value={a.id}>{a.label}{a.pickupAvailable ? '' : ' (no pickup here)'}</option>)}
                </select>
              </Field>
            )}
            {pickupBlocked && <Note tone="warn">Courier pickup isn't available at PIN {chosenAddress.pincode}. Choose another address or send it yourself.</Note>}
            <label className="radio">
              <input type="radio" name="method" checked={method === 'SELF_SHIP'} onChange={() => setMethod('SELF_SHIP')} />
              <span><strong>I'll send it myself</strong><span className="small muted">Pack it with the return number and post it to our warehouse.</span></span>
            </label>
          </fieldset>
        )}

        {selected.length > 0 && (
          <div className="summary">
            <p>Estimated refund <strong>{formatMoney(estimate.toFixed(2))}</strong></p>
            <p className="small muted">Paid back to your original payment method after we check the item. Returns up to {formatMoney(e.policy.autoApproveMaxAmount)} are usually approved straight away.</p>
          </div>
        )}

        {tried && problems.length > 0 && selected.length > 0 && (
          <ul className="small field-error" role="alert">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
        )}
        <ErrorNote error={submit.error} />
        <div className="actions">
          <Button type="submit" busy={submit.isPending} disabled={selected.length === 0 || !!pickupBlocked}>
            Request return
          </Button>
          <Link to="/orders/$orderNo" params={{ orderNo }} className="btn btn-quiet">Back to order</Link>
        </div>
      </form>
    </section>
  );
}

function PhotoPicker({ photos, onChange }: { photos: Line['photos']; onChange: (p: Line['photos']) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const add = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    if (file.size > 5 * 1024 * 1024) return setError(new Error('Photos must be 5 MB or smaller.'));
    setBusy(true);
    try {
      const r = await uploadPhoto(file);
      onChange([...photos, { fileId: r.fileId, name: file.name }]);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="field">
      <label>Photos of the problem (required, up to 3)</label>
      <ul className="photos">
        {photos.map((p) => (
          <li key={p.fileId}>
            <span className="small">{p.name}</span>
            <button type="button" className="linklike small" onClick={() => onChange(photos.filter((x) => x.fileId !== p.fileId))}>Remove</button>
          </li>
        ))}
      </ul>
      {photos.length < 3 && (
        <input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={(e) => { void add(e.target.files?.[0]); e.target.value = ''; }} />
      )}
      {busy && <p className="small muted">Uploading…</p>}
      <ErrorNote error={error} />
    </div>
  );
}

export function ReturnNumber({ value }: { value: string }) {
  return <Code>{value}</Code>;
}
