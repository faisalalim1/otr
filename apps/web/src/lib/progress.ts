/** Maps lifecycle states onto the routing strip shown to people. */

export const ORDER_STEPS = ['Ordered', 'Confirmed', 'Shipped', 'Delivered'];
const ORDER_INDEX: Record<string, number> = {
  PLACED: 0,
  CONFIRMED: 1,
  PARTIALLY_CANCELLED: 1,
  PARTIALLY_SHIPPED: 2,
  SHIPPED: 2,
  PARTIALLY_DELIVERED: 2,
  DELIVERED: 4,
};

export function orderProgress(status: string, pendingPayment = false) {
  if (status === 'CANCELLED') return { current: 1, stopped: 'Cancelled' };
  // An order that hasn't been paid for is still at the first step, whatever the warehouse has done.
  if (pendingPayment) return { current: 0, stopped: null };
  return { current: ORDER_INDEX[status] ?? 0, stopped: null };
}

const PICKUP_STEPS = ['Requested', 'Approved', 'Pickup scheduled', 'On its way back', 'Being checked', 'Refund issued'];
const SELF_SHIP_STEPS = ['Requested', 'Approved', 'Sent by you', 'Being checked', 'Refund issued'];

const PICKUP_INDEX: Record<string, number> = {
  REQUESTED: 0, PENDING_REVIEW: 0, APPROVED: 1, PICKUP_SCHEDULED: 2, PICKUP_FAILED: 2, PICKED_UP: 3,
  RECEIVED: 4, INSPECTED: 4, REFUND_PENDING: 4, COMPLETED: 6,
};
const SELF_INDEX: Record<string, number> = {
  REQUESTED: 0, PENDING_REVIEW: 0, APPROVED: 1, RECEIVED: 3, INSPECTED: 3, REFUND_PENDING: 3, COMPLETED: 5,
};

const STOPPED: Record<string, string> = {
  REJECTED: 'Not approved',
  CANCELLED: 'Cancelled',
  SENT_BACK: "Didn't pass our check",
};

export function returnProgress(status: string, method: 'PICKUP' | 'SELF_SHIP', history: Array<{ to: string }>) {
  const steps = method === 'PICKUP' ? PICKUP_STEPS : SELF_SHIP_STEPS;
  const index = method === 'PICKUP' ? PICKUP_INDEX : SELF_INDEX;
  if (STOPPED[status]) {
    const reached = Math.min(steps.length - 1, Math.max(0, ...history.map((h) => index[h.to] ?? 0)));
    return { steps, current: reached, stopped: STOPPED[status] };
  }
  return { steps, current: index[status] ?? 0, stopped: null };
}

/** What a customer should read as the order's status: an unpaid order is "Payment pending" first. */
export function orderStatusView(status: string, pendingPayment: boolean, labels: Record<string, string>) {
  if (pendingPayment && status !== 'CANCELLED') return { value: 'PLACED', label: 'Payment pending' };
  return { value: status, label: labels[status] ?? status };
}
