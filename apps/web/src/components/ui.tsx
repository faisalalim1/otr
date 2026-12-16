import { createContext, useCallback, useContext, useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { ApiError, fetchFileUrl } from '../lib/api.js';
import { formatDateTime, formatMoney } from '../lib/format.js';

export function Money({ value, strong }: { value: string; strong?: boolean }) {
  return <span className={`money${strong ? ' strong' : ''}`}>{formatMoney(value)}</span>;
}

export function When({ iso }: { iso: string | null | undefined }) {
  if (!iso) return <span className="muted">—</span>;
  return <time dateTime={iso}>{formatDateTime(iso)}</time>;
}

/** Codes people read out on the phone (order, return, AWB numbers) are set in mono. */
export function Code({ children }: { children: ReactNode }) {
  return <span className="code">{children}</span>;
}

type Tone = 'neutral' | 'good' | 'warn' | 'bad' | 'active';
const TONE: Record<string, Tone> = {
  DELIVERED: 'good', COMPLETED: 'good', SUCCESSFUL: 'good', APPROVED: 'active', PASS: 'good', SENT: 'good',
  PENDING_REVIEW: 'warn', UNKNOWN: 'warn', PENDING_MANUAL: 'warn', PICKUP_FAILED: 'warn', DELAYED: 'warn', FAILED_ATTEMPT: 'warn', PARTIALLY_DELIVERED: 'active', PARTIALLY_SHIPPED: 'active',
  REJECTED: 'bad', CANCELLED: 'bad', FAILED: 'bad', SENT_BACK: 'bad', FAIL: 'bad', LOST: 'bad', PLACED: 'warn',
};

export function Status({ value, label }: { value: string; label?: string }) {
  return <span className={`status tone-${TONE[value] ?? 'neutral'}`}>{label ?? value}</span>;
}

export function Button({ variant = 'primary', busy, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'danger' | 'quiet'; busy?: boolean }) {
  return (
    <button {...rest} className={`btn btn-${variant} ${rest.className ?? ''}`} disabled={rest.disabled || busy} aria-busy={busy || undefined}>
      {busy ? 'Working…' : children}
    </button>
  );
}

/** Shows what went wrong and what to do; includes the reference support needs. */
export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  const e = error instanceof ApiError ? error : null;
  const hint =
    e?.code === 'VERSION_CONFLICT' ? ' Reload the page to see the latest version.' :
    e?.code === 'NETWORK_ERROR' ? '' : '';
  return (
    <div className="note note-bad" role="alert">
      <p>{e?.message ?? (error as Error).message ?? 'Something went wrong.'}{hint}</p>
      {e?.correlationId && <p className="small muted">Reference: <Code>{e.correlationId.slice(0, 8)}</Code></p>}
    </div>
  );
}

export function Note({ tone = 'info', children }: { tone?: 'info' | 'good' | 'warn' | 'bad'; children: ReactNode }) {
  return <div className={`note note-${tone}`}>{children}</div>;
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return <p className="muted loading" aria-live="polite">{label}</p>;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <p className="empty-title">{title}</p>
      {children}
    </div>
  );
}

export function Field({ label, error, hint, children, htmlFor }: { label: string; error?: string; hint?: ReactNode; children: ReactNode; htmlFor?: string }) {
  return (
    <div className={`field${error ? ' has-error' : ''}`}>
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {hint && !error && <p className="small muted">{hint}</p>}
      {error && <p className="small field-error">{error}</p>}
    </div>
  );
}

/**
 * The routing strip: a segmented progress band like the stripe on a courier label.
 * `current` is the index reached; `stopped` marks a path that ended early (rejected, cancelled).
 */
export function RoutingStrip({ steps, current, stopped }: { steps: string[]; current: number; stopped?: string | null }) {
  return (
    <div
      className={`strip${stopped ? ' strip-stopped' : ''}`}
      role="img"
      aria-label={
        stopped
          ? `${stopped} after ${steps[current] ?? steps[0]}`
          : current >= steps.length
            ? `Complete: ${steps.at(-1)}`
            : `Step ${current + 1} of ${steps.length}: ${steps[current]}`
      }
    >
      <ol>
        {steps.map((s, i) => (
          <li key={s} className={i < current ? 'done' : i === current ? 'here' : 'todo'}>
            <span className="bar" />
            <span className="lbl">{s}</span>
          </li>
        ))}
      </ol>
      {stopped && <p className="strip-stop">{stopped}</p>}
    </div>
  );
}

export function Timeline({ entries }: { entries: Array<{ key: string; title: ReactNode; at: string; detail?: ReactNode }> }) {
  if (!entries.length) return <p className="muted">No updates yet.</p>;
  return (
    <ol className="timeline">
      {entries.map((e) => (
        <li key={e.key}>
          <p className="tl-title">{e.title}</p>
          {e.detail && <p className="tl-detail">{e.detail}</p>}
          <p className="tl-when"><When iso={e.at} /></p>
        </li>
      ))}
    </ol>
  );
}

/** A photo behind sign-in: fetched with the token, shown from a local object URL. */
export function AuthImage({ src, alt }: { src: string; alt: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let revoked: string | null = null;
    fetchFileUrl(src)
      .then((u) => {
        revoked = u;
        setUrl(u);
      })
      .catch(() => setFailed(true));
    return () => {
      if (revoked) URL.revokeObjectURL(revoked);
    };
  }, [src]);
  if (failed) return <span className="muted small">Photo unavailable</span>;
  if (!url) return <span className="thumb thumb-loading" aria-label="Loading photo" />;
  return (
    <a href={url} target="_blank" rel="noreferrer" className="thumb">
      <img src={url} alt={alt} />
    </a>
  );
}

/** Native <dialog>: focus handling and Escape for free. */
export function Dialog({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} onClose={onClose} className="dialog" aria-labelledby="dialog-title">
      <div className="dialog-head">
        <h2 id="dialog-title">{title}</h2>
        <button type="button" className="btn btn-quiet" onClick={onClose} aria-label="Close">Close</button>
      </div>
      {open && children}
    </dialog>
  );
}

export function KV({ rows }: { rows: Array<[string, ReactNode]> }) {
  return (
    <dl className="kv">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function MoreButton({ onClick, busy }: { onClick: () => void; busy: boolean }) {
  return (
    <div className="more">
      <Button variant="secondary" onClick={onClick} busy={busy}>Show more</Button>
    </div>
  );
}

/** Sets the browser tab title for a screen, e.g. "Order ORD-10001 · Orders & Returns". */
export function usePageTitle(title: string | null | undefined) {
  useEffect(() => {
    if (!title) return;
    const previous = document.title;
    document.title = `${title} · Orders & Returns`;
    return () => {
      document.title = previous;
    };
  }, [title]);
}

/** A quiet square with the product's initial: stands in for a photo the catalogue doesn't have yet. */
export function ItemTile({ name }: { name: string | null | undefined }) {
  const initial = (name ?? '').trim().charAt(0).toUpperCase() || '·';
  return <span className="tile" aria-hidden="true">{initial}</span>;
}

/** A number with its label: the headline figures on the staff overview. */
export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'warn' | 'bad' }) {
  return (
    <div className={`stat${tone ? ` stat-${tone}` : ''}`}>
      <p className="stat-label">{label}</p>
      <p className="stat-value">{value}</p>
      {hint && <p className="stat-hint">{hint}</p>}
    </div>
  );
}

// ───── Toasts: a short confirmation after an action ─────
interface Toast {
  id: number;
  message: string;
  tone: 'good' | 'bad';
}
const ToastContext = createContext<(message: string, tone?: Toast['tone']) => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);
  const show = useCallback((message: string, tone: Toast['tone'] = 'good') => {
    const id = nextId.current++;
    setToasts((t) => [...t.slice(-2), { id, message, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000);
  }, []);
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.tone}`}>
            <span>{t.message}</span>
            <button type="button" className="toast-close" aria-label="Dismiss message" onClick={() => setToasts((all) => all.filter((x) => x.id !== t.id))}>×</button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
export function useToast() {
  return useContext(ToastContext);
}
