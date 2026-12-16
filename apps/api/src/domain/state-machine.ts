import { AppError } from '../common/app-error.js';

/**
 * Return lifecycle (review doc §5). Anything not listed is refused with
 * 409 INVALID_STATE_TRANSITION.
 */
export const RETURN_TRANSITIONS: Record<string, readonly string[]> = {
  REQUESTED: ['APPROVED', 'PENDING_REVIEW', 'CANCELLED'],
  PENDING_REVIEW: ['APPROVED', 'REJECTED', 'CANCELLED'],
  APPROVED: ['PICKUP_SCHEDULED', 'RECEIVED', 'CANCELLED'], // RECEIVED for self-ship
  PICKUP_SCHEDULED: ['PICKED_UP', 'PICKUP_FAILED', 'CANCELLED', 'RECEIVED'],
  PICKUP_FAILED: ['PICKUP_SCHEDULED', 'CANCELLED'],
  PICKED_UP: ['RECEIVED'],
  RECEIVED: ['INSPECTED'],
  INSPECTED: ['REFUND_PENDING', 'SENT_BACK'],
  REFUND_PENDING: ['COMPLETED'],
  REJECTED: [],
  CANCELLED: [],
  COMPLETED: [],
  SENT_BACK: [],
};

/** States from which the customer may still cancel (FR-RT-035). */
export const CUSTOMER_CANCELLABLE = ['REQUESTED', 'PENDING_REVIEW', 'APPROVED', 'PICKUP_SCHEDULED', 'PICKUP_FAILED'];

/** States in which the warehouse may record a receipt. */
export const RECEIVABLE = ['PICKED_UP', 'PICKUP_SCHEDULED', 'APPROVED'];

export function canTransition(from: string, to: string): boolean {
  return RETURN_TRANSITIONS[from]?.includes(to) ?? false;
}

export function assertTransition(from: string, to: string): void {
  if (!canTransition(from, to)) {
    throw new AppError('INVALID_STATE_TRANSITION', `A return in ${from} cannot move to ${to}.`, { from, to });
  }
}

/** Refund status rolled up from its attempts. */
export function rollUpRefundStatus(attemptStatuses: string[]): string {
  if (attemptStatuses.length === 0) return 'PENDING';
  const all = (s: string) => attemptStatuses.every((a) => a === s);
  const any = (s: string) => attemptStatuses.includes(s);
  if (all('SUCCESSFUL')) return 'SUCCESSFUL';
  if (any('PENDING_MANUAL')) return 'PENDING_MANUAL';
  if (any('UNKNOWN')) return 'UNKNOWN';
  if (any('PROCESSING') || any('PENDING')) return any('PROCESSING') ? 'PROCESSING' : 'PENDING';
  if (any('FAILED')) return 'FAILED';
  return 'PROCESSING';
}
