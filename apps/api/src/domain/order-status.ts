/** Order status is derived from the item ledgers, never set by hand (ADR-006). */
export function deriveOrderStatus(
  lines: Array<{ ordered: number; shipped: number; delivered: number; cancelled: number }>,
  paid: boolean,
): string {
  const ordered = sum(lines.map((l) => l.ordered));
  const cancelled = sum(lines.map((l) => l.cancelled));
  const shipped = sum(lines.map((l) => l.shipped));
  const delivered = sum(lines.map((l) => l.delivered));
  const live = ordered - cancelled;

  if (live === 0) return 'CANCELLED';
  if (delivered === live) return 'DELIVERED';
  if (delivered > 0) return 'PARTIALLY_DELIVERED';
  if (shipped === live) return 'SHIPPED';
  if (shipped > 0) return 'PARTIALLY_SHIPPED';
  if (cancelled > 0) return 'PARTIALLY_CANCELLED';
  return paid ? 'CONFIRMED' : 'PLACED';
}

function sum(xs: number[]) {
  return xs.reduce((a, b) => a + b, 0);
}
