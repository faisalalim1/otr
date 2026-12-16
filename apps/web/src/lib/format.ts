/** Money arrives from the API as a decimal string ("1499.00"); never parse it for arithmetic. */
export function formatMoney(amount: string, currency = 'INR'): string {
  const n = Number(amount);
  if (!Number.isFinite(n)) return amount;
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(n);
}

export function formatDateTime(iso: string, timeZone = 'Asia/Kolkata'): string {
  return new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(iso));
}

export function formatDate(iso: string, timeZone = 'Asia/Kolkata'): string {
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone }).format(new Date(iso));
}

/** "ORDER_STATUS" → "Order status" for internal values shown to staff. */
export function humanize(value: string): string {
  const s = value.toLowerCase().replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export const ORDER_LABEL: Record<string, string> = {
  PLACED: 'Awaiting payment',
  CONFIRMED: 'Confirmed',
  PARTIALLY_SHIPPED: 'Partly shipped',
  SHIPPED: 'Shipped',
  PARTIALLY_DELIVERED: 'Partly delivered',
  DELIVERED: 'Delivered',
  PARTIALLY_CANCELLED: 'Partly cancelled',
  CANCELLED: 'Cancelled',
};

export const SHIPMENT_LABEL: Record<string, string> = {
  CREATED: 'Packed',
  PICKED_UP: 'Picked up',
  IN_TRANSIT: 'In transit',
  OUT_FOR_DELIVERY: 'Out for delivery',
  DELIVERED: 'Delivered',
  DELAYED: 'Delayed',
  FAILED_ATTEMPT: 'Delivery attempt failed',
  RTO: 'Returning to seller',
  LOST: 'Lost in transit',
  UNKNOWN: 'Update',
};

export const REFUND_LABEL: Record<string, string> = {
  PENDING: 'Starting',
  PROCESSING: 'Processing',
  UNKNOWN: 'Checking with bank',
  SUCCESSFUL: 'Refunded',
  FAILED: 'Failed',
  PENDING_MANUAL: 'Bank transfer pending',
};

/** The date `days` working days (Mon–Fri) after `iso`. Used for "refund expected by". */
export function addWorkingDays(iso: string, days: number): Date {
  const d = new Date(iso);
  let left = Math.max(0, Math.floor(days));
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) left -= 1;
  }
  return d;
}

/** Banks take up to 7 working days to show a refund; show the customer a date, not a range. */
export const REFUND_WORKING_DAYS = 7;
const REFUND_IN_FLIGHT = new Set(['PENDING', 'PROCESSING', 'UNKNOWN']);
export function refundExpectedBy(refund: { status: string; createdAt: string }): string | null {
  if (!REFUND_IN_FLIGHT.has(refund.status)) return null;
  return formatDate(addWorkingDays(refund.createdAt, REFUND_WORKING_DAYS).toISOString());
}

/** How long something has waited: "just now", "25 min", "6 h", "3 d". */
export function waitingFor(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return '—';
  const mins = Math.floor((now.getTime() - new Date(iso).getTime()) / 60_000);
  if (!Number.isFinite(mins) || mins < 1) return 'just now';
  if (mins < 60) return `${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h`;
  return `${Math.floor(hours / 24)} d`;
}

/** Open work older than this is flagged in the staff queues. */
export const OVERDUE_HOURS = 48;
export function isOverdue(iso: string | null | undefined, now: Date = new Date()): boolean {
  return !!iso && now.getTime() - new Date(iso).getTime() > OVERDUE_HOURS * 3600_000;
}

/** "1 item" / "3 items". */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
