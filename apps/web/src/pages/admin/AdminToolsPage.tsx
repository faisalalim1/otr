import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api.js';
import { amount, digits } from '../../lib/inputs.js';
import { useAuth } from '../../lib/auth.js';
import { formatDateTime, formatMoney, humanize } from '../../lib/format.js';
import type { AuditEntry, Policy } from '../../lib/types.js';
import { Button, Code, ErrorNote, Field, KV, Loading, Note, Status, usePageTitle, useToast } from '../../components/ui.js';

const MODE_HELP: Record<string, string> = {
  SUCCESS: 'Refunds succeed immediately.',
  PENDING: 'Refunds stay "processing" until the reconciler checks them.',
  FAIL: 'The provider declines every refund.',
  TIMEOUT_CREATED: 'Provider times out, but the refund was created. The reconciler should confirm it without paying twice.',
  TIMEOUT_NOT_CREATED: 'Provider times out and never created the refund. The reconciler should mark it failed so finance can retry.',
};

export function AdminToolsPage() {
  const { can } = useAuth();
  usePageTitle('Tools');
  return (
    <section>
      <h1>Tools</h1>
      {can('returns.read.any') && <PolicyEditor />}
      {can('simulator.use') && <PaymentMode />}
      {can('audit.read') && <AuditTools />}
      {can('returns.read.any') && <Emails />}
    </section>
  );
}

function PaymentMode() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin', 'payment-mode'], queryFn: () => api<{ mode: string; modes: string[]; provider: string }>('/admin/simulator/payment-mode') });
  const m = useMutation({ mutationFn: (mode: string) => api('/admin/simulator/payment-mode', { method: 'PUT', body: { mode } }), onSuccess: () => qc.invalidateQueries({ queryKey: ['admin', 'payment-mode'] }) });
  if (!q.data) return <Loading />;
  return (
    <div className="panel">
      <h2>Test payment provider</h2>
      <p className="small muted">
        Applies to orders paid with the built-in test provider. New demo payments use: <strong>{q.data.provider === 'razorpay' ? 'Razorpay test mode' : 'built-in test provider'}</strong>.
      </p>
      <div className="modes" role="radiogroup" aria-label="Test provider behaviour">
        {q.data.modes.map((mode) => (
          <label key={mode} className={q.data.mode === mode ? 'mode on' : 'mode'}>
            <input type="radio" name="mode" checked={q.data.mode === mode} onChange={() => m.mutate(mode)} />
            <span><strong>{humanize(mode)}</strong><span className="small muted">{MODE_HELP[mode]}</span></span>
          </label>
        ))}
      </div>
      <ErrorNote error={m.error} />
    </div>
  );
}

function AuditTools() {
  const verify = useMutation({ mutationFn: () => api<{ intact: boolean; brokenAtId: string | null }>('/admin/audit/verify') });
  const log = useQuery({ queryKey: ['admin', 'audit'], queryFn: () => api<AuditEntry[]>('/admin/audit?limit=50') });
  return (
    <div className="panel">
      <h2>Audit log</h2>
      <div className="actions">
        <Button variant="secondary" onClick={() => verify.mutate()} busy={verify.isPending}>Verify audit chain</Button>
        {verify.data && (verify.data.intact ? <Note tone="good">Every entry is intact.</Note> : <Note tone="bad">Entry {verify.data.brokenAtId} was changed after it was written.</Note>)}
      </div>
      <ErrorNote error={log.error ?? verify.error} />
      {log.data && (
        <table className="table dense">
          <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Record</th><th>Reason</th></tr></thead>
          <tbody>
            {log.data.map((a) => (
              <tr key={a.id}>
                <td className="small">{formatDateTime(a.occurred_at)}</td>
                <td className="small">{a.actor_name ?? humanize(a.actor_role)}</td>
                <td className="small">{a.action}</td>
                <td className="small"><Code>{a.entity_id}</Code></td>
                <td className="small">{a.reason ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Emails() {
  const q = useQuery({ queryKey: ['admin', 'emails'], queryFn: () => api<Array<{ template: string; to_address: string; subject: string; status: string; created_at: string }>>('/admin/notifications'), refetchInterval: 10_000 });
  return (
    <div className="panel">
      <h2>Emails sent</h2>
      <p className="small muted">In development every email lands in Mailpit at localhost:8025.</p>
      <ErrorNote error={q.error} />
      {q.data && (
        <table className="table dense">
          <thead><tr><th>When</th><th>To</th><th>Subject</th><th>Status</th></tr></thead>
          <tbody>
            {q.data.map((n, i) => (
              <tr key={`${n.created_at}-${i}`}>
                <td className="small">{formatDateTime(n.created_at)}</td>
                <td className="small">{n.to_address}</td>
                <td className="small">{n.subject}</td>
                <td><Status value={n.status} label={humanize(n.status)} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

interface PolicyForm {
  windowDays: string;
  dayType: Policy['dayType'];
  amount: string;
  attempts: string;
  reasons: string[];
}
const toForm = (p: Policy): PolicyForm => ({
  windowDays: String(p.windowDays),
  dayType: p.dayType,
  amount: p.autoApproveMaxAmount,
  attempts: String(p.maxPickupAttempts),
  reasons: [...p.manualReviewReasons].sort(),
});

/** Checks the form before it is sent; the API applies the same rules again. */
export function policyFormErrors(f: PolicyForm): Partial<Record<'windowDays' | 'amount' | 'attempts', string>> {
  const errors: Partial<Record<'windowDays' | 'amount' | 'attempts', string>> = {};
  const days = Number(f.windowDays);
  if (!/^\d+$/.test(f.windowDays.trim()) || days < 1 || days > 90) errors.windowDays = 'Enter a whole number of days from 1 to 90.';
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(f.amount.trim())) errors.amount = 'Enter an amount like 2000 or 2000.00.';
  const attempts = Number(f.attempts);
  if (!/^\d+$/.test(f.attempts.trim()) || attempts < 1 || attempts > 5) errors.attempts = 'Enter a whole number from 1 to 5.';
  return errors;
}

/** The return policy. Saving publishes a new version; returns already open keep the version they started under. */
function PolicyEditor() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['admin', 'policy'], queryFn: () => api<Policy>('/admin/policy') });
  const [form, setForm] = useState<PolicyForm | null>(null);
  const [tried, setTried] = useState(false);
  const version = q.data?.version;
  useEffect(() => {
    if (q.data) setForm(toForm(q.data));
    // Reload the form only when a different version arrives, not on every background refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);

  const save = useMutation({
    mutationFn: (f: PolicyForm) =>
      api<Policy>('/admin/policy', {
        method: 'PUT',
        ifMatch: version,
        body: { windowDays: Number(f.windowDays), dayType: f.dayType, autoApproveMaxAmount: f.amount.trim(), manualReviewReasons: f.reasons, maxPickupAttempts: Number(f.attempts) },
      }),
    onSuccess: (p) => {
      qc.setQueryData(['admin', 'policy'], p);
      setTried(false);
      toast(p.version === version ? 'No changes to save.' : `Policy version ${p.version} now applies to new returns.`);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'VERSION_CONFLICT') void qc.invalidateQueries({ queryKey: ['admin', 'policy'] });
    },
  });

  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorNote error={q.error} />;
  const p = q.data;
  const label = (code: string) => p.reasons.find((r) => r.code === code)?.label ?? humanize(code);

  if (!can('policy.manage') || !form) {
    return (
      <div className="panel">
        <h2>Return policy <span className="small muted">version {p.version}</span></h2>
        <KV
          rows={[
            ['Return window', `${p.windowDays} ${p.dayType === 'BUSINESS' ? 'working' : 'calendar'} days after delivery`],
            ['Approved automatically up to', formatMoney(p.autoApproveMaxAmount)],
            ['Always reviewed by staff', p.manualReviewReasons.length ? p.manualReviewReasons.map(label).join(', ') : 'Nothing'],
            ['Pickup attempts', String(p.maxPickupAttempts)],
          ]}
        />
        {!can('policy.manage') && <p className="small muted">Only an admin can change the policy.</p>}
      </div>
    );
  }

  const errors = policyFormErrors(form);
  const serverFields = save.error instanceof ApiError ? save.error.fields : {};
  const changed = JSON.stringify(form) !== JSON.stringify(toForm(p));
  const set = (patch: Partial<PolicyForm>) => setForm({ ...form, ...patch });
  return (
    <div className="panel">
      <h2>Return policy <span className="small muted">version {p.version}</span></h2>
      <p className="small muted">Saving publishes a new version for new returns. Returns already in progress keep the rules they started under.</p>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (Object.keys(errors).length === 0) save.mutate(form);
        }}
      >
        <div className="grid-3">
          <Field label="Return window (days)" htmlFor="pol-days" error={(tried || changed ? errors.windowDays : undefined) ?? serverFields.windowDays}>
            <input id="pol-days" inputMode="numeric" value={form.windowDays} onChange={(e) => set({ windowDays: digits(e.target.value, 2) })} />
          </Field>
          <Field label="Days counted as" htmlFor="pol-type">
            <select id="pol-type" value={form.dayType} onChange={(e) => set({ dayType: e.target.value as Policy['dayType'] })}>
              <option value="CALENDAR">Calendar days</option>
              <option value="BUSINESS">Working days (Mon–Fri)</option>
            </select>
          </Field>
          <Field label="Approve automatically up to (₹)" htmlFor="pol-amount" error={(tried || changed ? errors.amount : undefined) ?? serverFields.autoApproveMaxAmount}>
            <input id="pol-amount" inputMode="decimal" value={form.amount} onChange={(e) => set({ amount: amount(e.target.value) })} />
          </Field>
          <Field label="Pickup attempts before cancelling" htmlFor="pol-attempts" error={(tried || changed ? errors.attempts : undefined) ?? serverFields.maxPickupAttempts}>
            <input id="pol-attempts" inputMode="numeric" value={form.attempts} onChange={(e) => set({ attempts: digits(e.target.value, 1) })} />
          </Field>
        </div>
        <fieldset className="checks">
          <legend>Always send to staff review when the reason is</legend>
          {p.reasons.map((r) => (
            <label key={r.code} className="check">
              <input
                type="checkbox"
                checked={form.reasons.includes(r.code)}
                onChange={(e) => set({ reasons: (e.target.checked ? [...form.reasons, r.code] : form.reasons.filter((c) => c !== r.code)).sort() })}
              />
              {r.label}
            </label>
          ))}
          {serverFields.manualReviewReasons && <p className="small field-error">{serverFields.manualReviewReasons}</p>}
        </fieldset>
        {save.error && Object.keys(serverFields).length === 0 && <ErrorNote error={save.error} />}
        <div className="actions">
          <Button type="submit" busy={save.isPending} disabled={!changed}>Publish new version</Button>
          {changed && <Button type="button" variant="quiet" onClick={() => { setForm(toForm(p)); setTried(false); }}>Discard changes</Button>}
        </div>
      </form>
    </div>
  );
}
