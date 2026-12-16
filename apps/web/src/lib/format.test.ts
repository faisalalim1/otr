import { describe, expect, it } from 'vitest';
import { addWorkingDays, formatDateTime, formatMoney, isOverdue, plural, refundExpectedBy, waitingFor } from './format.js';
import { orderProgress, orderStatusView } from './progress.js';
import { cartTotals } from './cart.js';

describe('formatMoney', () => {
  it('formats INR with Indian digit grouping', () => {
    expect(formatMoney('149999.50')).toBe('₹1,49,999.50');
  });
  it('returns the raw value when it is not a number', () => {
    expect(formatMoney('n/a')).toBe('n/a');
  });
});

describe('formatDateTime', () => {
  it('shows times in Asia/Kolkata', () => {
    expect(formatDateTime('2026-11-28T10:30:00Z')).toContain('4:00');
  });
});

describe('addWorkingDays', () => {
  it('skips the weekend', () => {
    // Friday 4 Dec 2026 + 1 working day = Monday 7 Dec.
    expect(addWorkingDays('2026-12-04T10:00:00Z', 1).toISOString().slice(0, 10)).toBe('2026-12-07');
    expect(addWorkingDays('2026-12-04T10:00:00Z', 7).toISOString().slice(0, 10)).toBe('2026-12-15');
  });
  it('returns the same day for zero or negative days', () => {
    expect(addWorkingDays('2026-12-04T10:00:00Z', 0).toISOString().slice(0, 10)).toBe('2026-12-04');
    expect(addWorkingDays('2026-12-04T10:00:00Z', -3).toISOString().slice(0, 10)).toBe('2026-12-04');
  });
});

describe('refundExpectedBy', () => {
  it('gives a date only while the refund is on its way', () => {
    expect(refundExpectedBy({ status: 'PROCESSING', createdAt: '2026-12-04T10:00:00Z' })).toBe('15 Dec 2026');
    expect(refundExpectedBy({ status: 'SUCCESSFUL', createdAt: '2026-12-04T10:00:00Z' })).toBeNull();
    expect(refundExpectedBy({ status: 'FAILED', createdAt: '2026-12-04T10:00:00Z' })).toBeNull();
    expect(refundExpectedBy({ status: 'PENDING_MANUAL', createdAt: '2026-12-04T10:00:00Z' })).toBeNull();
  });
});

describe('waitingFor / isOverdue', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  it('picks a readable unit', () => {
    expect(waitingFor('2026-12-10T11:59:40Z', now)).toBe('just now');
    expect(waitingFor('2026-12-10T11:35:00Z', now)).toBe('25 min');
    expect(waitingFor('2026-12-10T06:00:00Z', now)).toBe('6 h');
    expect(waitingFor('2026-12-07T11:00:00Z', now)).toBe('3 d');
  });
  it('handles missing, invalid and future times', () => {
    expect(waitingFor(null, now)).toBe('—');
    expect(waitingFor('not a date', now)).toBe('just now');
    expect(waitingFor('2026-12-11T12:00:00Z', now)).toBe('just now');
  });
  it('flags work older than two days', () => {
    expect(isOverdue('2026-12-08T11:59:00Z', now)).toBe(true);
    expect(isOverdue('2026-12-08T12:30:00Z', now)).toBe(false);
    expect(isOverdue(null, now)).toBe(false);
  });
});

describe('plural', () => {
  it('agrees with the count', () => {
    expect(plural(1, 'item')).toBe('1 item');
    expect(plural(0, 'item')).toBe('0 items');
    expect(plural(2, 'box', 'boxes')).toBe('2 boxes');
  });
});

describe('order status shown to customers', () => {
  const labels = { SHIPPED: 'Shipped', CANCELLED: 'Cancelled' };
  it('shows an unpaid order as payment pending at the first step', () => {
    expect(orderStatusView('SHIPPED', true, labels)).toEqual({ value: 'PLACED', label: 'Payment pending' });
    expect(orderProgress('SHIPPED', true)).toEqual({ current: 0, stopped: null });
  });
  it('leaves paid and cancelled orders alone', () => {
    expect(orderStatusView('SHIPPED', false, labels)).toEqual({ value: 'SHIPPED', label: 'Shipped' });
    expect(orderStatusView('CANCELLED', true, labels)).toEqual({ value: 'CANCELLED', label: 'Cancelled' });
    expect(orderProgress('CANCELLED', true).stopped).toBe('Cancelled');
    expect(orderProgress('DELIVERED').current).toBe(4);
  });
});

describe('cartTotals', () => {
  const shipping = { fee: '49.00', freeFrom: '999.00' };
  it('adds the delivery fee below the free-delivery amount', () => {
    expect(cartTotals([{ price: '499.00', quantity: 1 }], shipping)).toEqual({ subtotal: '499.00', shipping: '49.00', total: '548.00', untilFreeShipping: '500.00' });
  });
  it('is free from the threshold, exactly', () => {
    expect(cartTotals([{ price: '499.50', quantity: 2 }], shipping)).toEqual({ subtotal: '999.00', shipping: '0.00', total: '999.00', untilFreeShipping: null });
    expect(cartTotals([{ price: '998.99', quantity: 1 }], shipping).shipping).toBe('49.00');
  });
  it('charges nothing for an empty cart and does not drift on awkward prices', () => {
    expect(cartTotals([], shipping)).toEqual({ subtotal: '0.00', shipping: '0.00', total: '0.00', untilFreeShipping: null });
    expect(cartTotals([{ price: '0.10', quantity: 3 }, { price: '0.20', quantity: 1 }], shipping).subtotal).toBe('0.50');
  });
});
