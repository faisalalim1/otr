import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { api } from '../../lib/api.js';
import { useAuth } from '../../lib/auth.js';
import { formatMoney, isOverdue, plural, waitingFor } from '../../lib/format.js';
import type { Dashboard, QueueId } from '../../lib/types.js';
import { ErrorNote, Loading, Stat, usePageTitle } from '../../components/ui.js';

/** The open queues, in the order work flows through them. */
export const OPEN_QUEUES: Array<{ id: QueueId; label: string; team: string }> = [
  { id: 'review', label: 'Needs review', team: 'Support' },
  { id: 'pickup', label: 'Awaiting pickup', team: 'Logistics' },
  { id: 'warehouse', label: 'At or heading to warehouse', team: 'Warehouse' },
  { id: 'refund', label: 'Refund in progress', team: 'Finance' },
];

function duration(hours: number) {
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
  return hours < 48 ? `${Math.round(hours * 10) / 10} h` : `${Math.round((hours / 24) * 10) / 10} d`;
}

/** Staff home: what is waiting, what is stuck, and how the last 30 days went. */
export function AdminDashboardPage() {
  usePageTitle('Overview');
  const { can } = useAuth();
  const q = useQuery({ queryKey: ['admin', 'dashboard'], queryFn: () => api<Dashboard>('/admin/dashboard'), refetchInterval: 30_000 });
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorNote error={q.error} />;
  const d = q.data;
  const stuck = d.refundsNeedingAction;
  const stuckTotal = stuck.failed.count + stuck.unknown.count + stuck.bankTransfer.count;
  const maxUnits = Math.max(1, ...d.topReasons.map((r) => r.units));
  const m = d.last30Days;

  return (
    <section>
      <div className="page-head">
        <h1>Overview</h1>
      </div>

      <h2 className="section-title">Waiting now</h2>
      <ul className="queue-cards">
        {OPEN_QUEUES.map((x) => {
          const c = d.queues[x.id];
          const late = c.count > 0 && isOverdue(c.oldestAt);
          return (
            <li key={x.id}>
              <Link to="/admin/returns" search={{ queue: x.id }} className={`queue-card${c.count === 0 ? ' is-clear' : ''}`}>
                <span className="queue-team">{x.team}</span>
                <span className="queue-count">{c.count}</span>
                <span className="queue-label">{x.label}</span>
                <span className={`queue-age${late ? ' is-late' : ''}`}>
                  {c.count === 0 ? 'All clear' : `${late ? 'Overdue: oldest' : 'Oldest'} waiting ${waitingFor(c.oldestAt)}`}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>

      {can('refunds.read') && (
        <>
          <h2 className="section-title">Refunds that need someone</h2>
          {stuckTotal === 0 ? (
            <p className="muted">No refunds are stuck. Failed refunds, bank transfers to make and refunds the provider hasn't confirmed show up here.</p>
          ) : (
            <div className="stats">
              <Stat label="Failed" value={stuck.failed.count} hint={stuck.failed.count ? `${formatMoney(stuck.failed.amount)} to retry` : 'None'} tone={stuck.failed.count ? 'bad' : undefined} />
              <Stat label="Bank transfers to make" value={stuck.bankTransfer.count} hint={stuck.bankTransfer.count ? `${formatMoney(stuck.bankTransfer.amount)} for cash-on-delivery orders` : 'None'} tone={stuck.bankTransfer.count ? 'warn' : undefined} />
              <Stat label="Checking with provider" value={stuck.unknown.count} hint={stuck.unknown.count ? `${formatMoney(stuck.unknown.amount)} unconfirmed` : 'None'} tone={stuck.unknown.count ? 'warn' : undefined} />
            </div>
          )}
          {stuckTotal > 0 && <p className="small"><Link to="/admin/refunds">Open refunds</Link></p>}
        </>
      )}

      <h2 className="section-title">Last 30 days</h2>
      <div className="stats">
        <Stat label="Returns requested" value={m.returnsRequested} />
        <Stat label="Refunded" value={formatMoney(m.refundedAmount)} hint={plural(m.refundsCompleted, 'refund')} />
        <Stat label="Request to refund" value={m.avgHoursToRefund === null ? '—' : duration(m.avgHoursToRefund)} hint={m.avgHoursToRefund === null ? 'No completed returns yet' : 'Average for completed returns'} />
        <Stat label="Return rate" value={m.returnRatePct === null ? '—' : `${m.returnRatePct}%`} hint={m.returnRatePct === null ? 'No delivered orders yet' : `${m.ordersWithReturn} of ${plural(m.deliveredOrders, 'delivered order')}`} />
      </div>

      <h2 className="section-title">Why items come back</h2>
      {d.topReasons.length === 0 ? (
        <p className="muted">No returns in the last 30 days.</p>
      ) : (
        <table className="reasons">
          <caption className="sr-only">Units returned by reason, last 30 days</caption>
          <thead className="sr-only"><tr><th>Reason</th><th>Units</th></tr></thead>
          <tbody>
            {d.topReasons.map((r) => (
              <tr key={r.code} title={`${r.label}: ${plural(r.units, 'unit')}`}>
                <th scope="row">{r.label}</th>
                <td className="reason-bar"><span style={{ width: `${(r.units / maxUnits) * 100}%` }} /></td>
                <td className="reason-units">{plural(r.units, 'unit')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
