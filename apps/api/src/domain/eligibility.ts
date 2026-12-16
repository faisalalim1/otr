/**
 * Return eligibility (FR-RT-011, BR-002/003/004).
 * The deadline is the end of day N after delivery, in the policy's timezone.
 */

/** Calendar date (YYYY-MM-DD) of an instant in a timezone. */
export function zonedDate(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    instant,
  );
}

/** Offset (ms) of a timezone at an instant: local wall time minus UTC. */
function tzOffsetMs(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function addBusinessDays(date: string, days: number): string {
  let d = date;
  let left = days;
  while (left > 0) {
    d = addDays(d, 1);
    const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (dow !== 0 && dow !== 6) left -= 1;
  }
  return d;
}

/** Last instant a return may be requested. */
export function returnDeadline(params: {
  deliveredAt: Date;
  windowDays: number;
  timeZone: string;
  dayType?: 'CALENDAR' | 'BUSINESS';
  cutoffInclusive?: boolean;
}): Date {
  const { deliveredAt, windowDays, timeZone, dayType = 'CALENDAR', cutoffInclusive = true } = params;
  const start = zonedDate(deliveredAt, timeZone);
  const lastDay = dayType === 'BUSINESS' ? addBusinessDays(start, windowDays) : addDays(start, windowDays);
  const day = cutoffInclusive ? lastDay : addDays(lastDay, -1);
  // 23:59:59.999 local time on `day`, converted to UTC.
  const naiveUtc = new Date(`${day}T23:59:59.999Z`);
  const offset = tzOffsetMs(naiveUtc, timeZone);
  return new Date(naiveUtc.getTime() - offset);
}

export type IneligibleReason =
  | 'NOT_DELIVERED'
  | 'WINDOW_EXPIRED'
  | 'NOT_RETURNABLE'
  | 'CATEGORY_EXCLUDED'
  | 'NOTHING_LEFT_TO_RETURN';

export interface ItemEligibility {
  eligible: boolean;
  returnableQty: number;
  deadline: Date | null;
  reason?: IneligibleReason;
}

export function itemEligibility(params: {
  now: Date;
  isReturnable: boolean;
  categoryCode: string;
  deliveredQty: number;
  activeReturnQty: number;
  returnedQty: number;
  deliveredAt: Date | null;
  policy: {
    window_days: number;
    timezone: string;
    day_type: 'CALENDAR' | 'BUSINESS';
    cutoff_inclusive: boolean;
    non_returnable_categories: string[];
  };
}): ItemEligibility {
  const { now, policy } = params;
  if (!params.isReturnable) return { eligible: false, returnableQty: 0, deadline: null, reason: 'NOT_RETURNABLE' };
  if (policy.non_returnable_categories.includes(params.categoryCode)) {
    return { eligible: false, returnableQty: 0, deadline: null, reason: 'CATEGORY_EXCLUDED' };
  }
  if (params.deliveredQty <= 0 || !params.deliveredAt) {
    return { eligible: false, returnableQty: 0, deadline: null, reason: 'NOT_DELIVERED' };
  }
  const deadline = returnDeadline({
    deliveredAt: params.deliveredAt,
    windowDays: policy.window_days,
    timeZone: policy.timezone,
    dayType: policy.day_type,
    cutoffInclusive: policy.cutoff_inclusive,
  });
  if (now.getTime() > deadline.getTime()) {
    return { eligible: false, returnableQty: 0, deadline, reason: 'WINDOW_EXPIRED' };
  }
  const left = params.deliveredQty - params.activeReturnQty - params.returnedQty;
  if (left <= 0) return { eligible: false, returnableQty: 0, deadline, reason: 'NOTHING_LEFT_TO_RETURN' };
  return { eligible: true, returnableQty: left, deadline };
}

export const INELIGIBLE_MESSAGE: Record<IneligibleReason, string> = {
  NOT_DELIVERED: 'This item has not been delivered yet.',
  WINDOW_EXPIRED: 'The return window for this item has closed.',
  NOT_RETURNABLE: 'This item cannot be returned.',
  CATEGORY_EXCLUDED: 'Items in this category cannot be returned.',
  NOTHING_LEFT_TO_RETURN: 'All units of this item are already returned or in a return.',
};
