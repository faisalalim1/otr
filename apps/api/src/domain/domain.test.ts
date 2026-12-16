import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { fromPaise, sumMoney, toPaise } from './money.js';
import { allocateAcrossPayments, refundForUnits } from './refund-calc.js';
import { assertTransition, canTransition, rollUpRefundStatus, RETURN_TRANSITIONS } from './state-machine.js';
import { itemEligibility, returnDeadline } from './eligibility.js';
import { deriveOrderStatus } from './order-status.js';
import { applyTrackingEvent, normalizeStatus, trackingDedupeKey } from './tracking.js';
import { decideAutoApproval } from './auto-approval.js';

describe('money', () => {
  it('round-trips decimal strings through paise', () => {
    expect(fromPaise(toPaise('1499.5'))).toBe('1499.50');
    expect(fromPaise(toPaise('0.07'))).toBe('0.07');
    expect(sumMoney(['0.10', '0.20'])).toBe('0.30'); // no float drift
  });
  it('rejects malformed amounts', () => {
    expect(() => toPaise('12.345')).toThrow();
    expect(() => toPaise('abc')).toThrow();
  });
});

describe('refundForUnits (TC-RF-013)', () => {
  it('splits ₹1,400 over 3 units as 466.66 / 466.66 / 466.68', () => {
    const line = { lineTotal: '1400.00', quantity: 3 };
    expect(refundForUnits({ ...line, alreadyRefundedUnits: 0, units: 1 })).toBe('466.66');
    expect(refundForUnits({ ...line, alreadyRefundedUnits: 1, units: 1 })).toBe('466.66');
    expect(refundForUnits({ ...line, alreadyRefundedUnits: 2, units: 1 })).toBe('466.68');
  });
  it('refuses more units than ordered', () => {
    expect(() => refundForUnits({ lineTotal: '100.00', quantity: 2, alreadyRefundedUnits: 1, units: 2 })).toThrow();
  });
  it('property: refunds for every split of a line always sum to the line total, to the paisa', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 1, max: 2 ** 20 }),
        (totalPaise, qty, seed) => {
          const lineTotal = fromPaise(BigInt(totalPaise));
          let done = 0;
          let s = seed;
          const parts: string[] = [];
          while (done < qty) {
            const k = 1 + (s % (qty - done));
            s = Math.floor(s / 2) + 7;
            parts.push(refundForUnits({ lineTotal, quantity: qty, alreadyRefundedUnits: done, units: k }));
            done += k;
          }
          expect(sumMoney(parts)).toBe(lineTotal);
        },
      ),
    );
  });
});

describe('allocateAcrossPayments (TC-RF-009)', () => {
  it('splits a ₹1,000 refund across card ₹700 and wallet ₹300', () => {
    expect(
      allocateAcrossPayments('1000.00', [
        { id: 'card', refundable: '700.00' },
        { id: 'wallet', refundable: '300.00' },
      ]),
    ).toEqual([
      { paymentId: 'card', amount: '700.00' },
      { paymentId: 'wallet', amount: '300.00' },
    ]);
  });
  it('refuses to refund more than is left on the payments', () => {
    expect(() => allocateAcrossPayments('100.01', [{ id: 'a', refundable: '100.00' }])).toThrow(
      'REFUND_EXCEEDS_BALANCE',
    );
  });
  it('property: never allocates more than each payment holds, and allocates exactly the amount', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 500_000 }), { minLength: 1, maxLength: 4 }), (caps) => {
        const payments = caps.map((c, i) => ({ id: `p${i}`, refundable: fromPaise(BigInt(c)) }));
        const total = caps.reduce((a, b) => a + b, 0);
        if (total === 0) return;
        const want = fromPaise(BigInt(Math.max(1, Math.floor(total / 2))));
        const out = allocateAcrossPayments(want, payments);
        expect(sumMoney(out.map((o) => o.amount))).toBe(want);
        for (const o of out) {
          const cap = payments.find((p) => p.id === o.paymentId)!.refundable;
          expect(toPaise(o.amount) <= toPaise(cap)).toBe(true);
        }
      }),
    );
  });
});

describe('return state machine (TC-SM-001)', () => {
  it('allows the happy path', () => {
    const path = ['REQUESTED', 'APPROVED', 'PICKUP_SCHEDULED', 'PICKED_UP', 'RECEIVED', 'INSPECTED', 'REFUND_PENDING', 'COMPLETED'];
    for (let i = 1; i < path.length; i++) expect(canTransition(path[i - 1]!, path[i]!)).toBe(true);
  });
  it('terminal states allow nothing', () => {
    for (const t of ['REJECTED', 'CANCELLED', 'COMPLETED', 'SENT_BACK']) expect(RETURN_TRANSITIONS[t]).toEqual([]);
  });
  it('refuses every pair not in the table', () => {
    const states = Object.keys(RETURN_TRANSITIONS);
    let refused = 0;
    for (const from of states) {
      for (const to of states) {
        if (RETURN_TRANSITIONS[from]!.includes(to)) continue;
        expect(() => assertTransition(from, to)).toThrow(/cannot move/);
        refused++;
      }
    }
    expect(refused).toBeGreaterThan(140);
  });
  it('cannot cancel after pickup', () => {
    expect(canTransition('PICKED_UP', 'CANCELLED')).toBe(false);
  });
});

describe('refund status roll-up', () => {
  it.each([
    [['SUCCESSFUL', 'SUCCESSFUL'], 'SUCCESSFUL'],
    [['SUCCESSFUL', 'UNKNOWN'], 'UNKNOWN'],
    [['SUCCESSFUL', 'PROCESSING'], 'PROCESSING'],
    [['SUCCESSFUL', 'FAILED'], 'FAILED'],
    [['PENDING_MANUAL'], 'PENDING_MANUAL'],
    [['PENDING'], 'PENDING'],
  ])('%j → %s', (input, expected) => {
    expect(rollUpRefundStatus(input)).toBe(expected);
  });
});

describe('return deadline (BR-003)', () => {
  const policy = {
    window_days: 7,
    timezone: 'Asia/Kolkata',
    day_type: 'CALENDAR' as const,
    cutoff_inclusive: true,
    non_returnable_categories: ['INNERWEAR'],
  };
  it('is 23:59:59.999 IST on day 7 after delivery', () => {
    // Delivered 25 Nov 2026 22:00 IST (16:30 UTC) → deadline 2 Dec 2026 23:59:59.999 IST = 18:29:59.999 UTC
    const d = returnDeadline({ deliveredAt: new Date('2026-11-25T16:30:00Z'), windowDays: 7, timeZone: 'Asia/Kolkata' });
    expect(d.toISOString()).toBe('2026-12-02T18:29:59.999Z');
  });
  it('uses the local date, not UTC, for late-night deliveries', () => {
    // 00:30 IST on 26 Nov is still 25 Nov in UTC
    const d = returnDeadline({ deliveredAt: new Date('2026-11-25T19:00:00Z'), windowDays: 7, timeZone: 'Asia/Kolkata' });
    expect(d.toISOString()).toBe('2026-12-03T18:29:59.999Z');
  });
  it('skips weekends for business days (TC-RT-023)', () => {
    // Friday 27 Nov 2026 + 2 business days → Tuesday 1 Dec
    const d = returnDeadline({
      deliveredAt: new Date('2026-11-27T06:00:00Z'),
      windowDays: 2,
      timeZone: 'Asia/Kolkata',
      dayType: 'BUSINESS',
    });
    expect(d.toISOString()).toBe('2026-12-01T18:29:59.999Z');
  });
  it('accepts a return one millisecond before the cutoff and refuses one after (TC-RT-002/003)', () => {
    const base = {
      isReturnable: true,
      categoryCode: 'APPAREL',
      deliveredQty: 1,
      activeReturnQty: 0,
      returnedQty: 0,
      deliveredAt: new Date('2026-11-25T16:30:00Z'),
      policy,
    };
    expect(itemEligibility({ ...base, now: new Date('2026-12-02T18:29:59.998Z') }).eligible).toBe(true);
    const late = itemEligibility({ ...base, now: new Date('2026-12-02T18:30:00.000Z') });
    expect(late).toMatchObject({ eligible: false, reason: 'WINDOW_EXPIRED' });
  });
  it('blocks excluded categories, non-returnable items and fully returned lines', () => {
    const base = {
      now: new Date('2026-11-26T00:00:00Z'),
      isReturnable: true,
      categoryCode: 'APPAREL',
      deliveredQty: 2,
      activeReturnQty: 1,
      returnedQty: 1,
      deliveredAt: new Date('2026-11-25T00:00:00Z'),
      policy,
    };
    expect(itemEligibility(base).reason).toBe('NOTHING_LEFT_TO_RETURN');
    expect(itemEligibility({ ...base, categoryCode: 'INNERWEAR' }).reason).toBe('CATEGORY_EXCLUDED');
    expect(itemEligibility({ ...base, isReturnable: false }).reason).toBe('NOT_RETURNABLE');
    expect(itemEligibility({ ...base, deliveredQty: 0, deliveredAt: null }).reason).toBe('NOT_DELIVERED');
    expect(itemEligibility({ ...base, activeReturnQty: 0, returnedQty: 0 }).returnableQty).toBe(2);
  });
});

describe('order status derivation', () => {
  const l = (ordered: number, shipped: number, delivered: number, cancelled: number) => ({ ordered, shipped, delivered, cancelled });
  it.each([
    [[l(1, 0, 0, 0)], false, 'PLACED'],
    [[l(1, 0, 0, 0)], true, 'CONFIRMED'],
    [[l(2, 1, 0, 0)], true, 'PARTIALLY_SHIPPED'],
    [[l(2, 2, 0, 0)], true, 'SHIPPED'],
    [[l(2, 2, 1, 0)], true, 'PARTIALLY_DELIVERED'],
    [[l(2, 2, 2, 0)], true, 'DELIVERED'],
    [[l(2, 0, 0, 1)], true, 'PARTIALLY_CANCELLED'],
    [[l(2, 0, 0, 2)], true, 'CANCELLED'],
    [[l(2, 1, 1, 1)], true, 'DELIVERED'],
  ])('%j paid=%s → %s', (lines, paid, expected) => {
    expect(deriveOrderStatus(lines, paid)).toBe(expected);
  });
});

describe('tracking rules (TC-OT-015/016)', () => {
  const delivered = { status: 'DELIVERED', statusRank: 90, lastEventAt: new Date('2026-11-25T10:00:00Z') };
  it('a late IN_TRANSIT never overwrites DELIVERED', () => {
    expect(applyTrackingEvent(delivered, { status: 'IN_TRANSIT', eventAt: new Date('2026-11-24T10:00:00Z') })).toEqual({
      advance: false,
      exception: undefined,
    });
  });
  it('a higher-ranked event advances and clears the exception', () => {
    const cur = { status: 'IN_TRANSIT', statusRank: 40, lastEventAt: new Date('2026-11-24T10:00:00Z') };
    expect(applyTrackingEvent(cur, { status: 'OUT_FOR_DELIVERY', eventAt: new Date('2026-11-25T08:00:00Z') })).toEqual({
      advance: true,
      exception: null,
    });
  });
  it('a delay is shown as an exception, not a new status', () => {
    const cur = { status: 'IN_TRANSIT', statusRank: 40, lastEventAt: new Date('2026-11-24T10:00:00Z') };
    expect(applyTrackingEvent(cur, { status: 'DELAYED', eventAt: new Date('2026-11-25T08:00:00Z') })).toEqual({
      advance: false,
      exception: 'DELAYED',
    });
  });
  it('maps provider wording and builds a stable dedupe key', () => {
    expect(normalizeStatus('SHIPROCKET', 'Out For Delivery')).toBe('OUT_FOR_DELIVERY');
    expect(normalizeStatus('SHIPROCKET', 'Something New')).toBeNull();
    expect(normalizeStatus('SIMULATOR', 'picked_up')).toBe('PICKED_UP');
    const at = new Date('2026-11-25T10:00:00Z');
    expect(trackingDedupeKey('SR', 'AWB1', 'Delivered', at)).toBe(trackingDedupeKey('SR', 'AWB1', 'DELIVERED ', at));
  });
});

describe('auto-approval (TC-RT-019/020)', () => {
  const policy = { auto_approve_max_amount: '2000.00', manual_review_reasons: ['DAMAGED', 'WRONG_ITEM'] };
  it('approves low-value returns with ordinary reasons', () => {
    expect(decideAutoApproval({ estimatedRefund: '2000.00', reasonCodes: ['SIZE_ISSUE'], policy }).autoApprove).toBe(true);
  });
  it('sends high value or flagged reasons to review', () => {
    expect(decideAutoApproval({ estimatedRefund: '2000.01', reasonCodes: ['SIZE_ISSUE'], policy }).autoApprove).toBe(false);
    expect(decideAutoApproval({ estimatedRefund: '10.00', reasonCodes: ['DAMAGED'], policy }).autoApprove).toBe(false);
  });
});
