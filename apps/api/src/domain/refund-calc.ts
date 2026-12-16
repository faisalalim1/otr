import { fromPaise, toPaise } from './money.js';

/**
 * Refundable amount for `units` of an order line (FR-RF-021, ADR-004).
 *
 * The line total (price × qty − line discount + line tax) is split evenly per unit,
 * rounded down to the paisa. The rounding remainder goes to the LAST unit refunded,
 * so the sum of all unit refunds always equals the line total exactly.
 *
 * Example: line total 1400.00 for 3 units → 466.66, 466.66, 466.68.
 */
export function refundForUnits(params: {
  lineTotal: string;
  quantity: number;
  alreadyRefundedUnits: number;
  units: number;
}): string {
  const { lineTotal, quantity, alreadyRefundedUnits, units } = params;
  if (!Number.isInteger(units) || units <= 0) throw new Error('units must be a positive integer');
  if (alreadyRefundedUnits < 0 || alreadyRefundedUnits + units > quantity) {
    throw new Error('Cannot refund more units than were ordered');
  }
  const total = toPaise(lineTotal);
  const perUnit = total / BigInt(quantity); // floor (non-negative)
  let amount = perUnit * BigInt(units);
  if (alreadyRefundedUnits + units === quantity) {
    amount += total - perUnit * BigInt(quantity); // remainder on the last unit
  }
  return fromPaise(amount);
}

/**
 * Split a refund across the order's payments, newest capture first (FR-RF-038).
 * Each payment can give back at most what is still refundable on it.
 */
export function allocateAcrossPayments(
  amount: string,
  payments: Array<{ id: string; refundable: string }>,
): Array<{ paymentId: string; amount: string }> {
  let remaining = toPaise(amount);
  const out: Array<{ paymentId: string; amount: string }> = [];
  for (const p of payments) {
    if (remaining <= 0n) break;
    const available = toPaise(p.refundable);
    if (available <= 0n) continue;
    const take = available < remaining ? available : remaining;
    out.push({ paymentId: p.id, amount: fromPaise(take) });
    remaining -= take;
  }
  if (remaining > 0n) throw new Error('REFUND_EXCEEDS_BALANCE');
  return out;
}
