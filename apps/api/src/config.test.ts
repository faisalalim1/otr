import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const base = {
  DATABASE_URL: 'postgres://otr:otr@localhost:5432/otr',
  JWT_SECRET: 'x'.repeat(32),
};

describe('loadConfig', () => {
  it('applies safe defaults (fake payments, courier simulator)', () => {
    const cfg = loadConfig(base);
    expect(cfg.PAYMENT_PROVIDER).toBe('fake');
    expect(cfg.COURIER_PROVIDER).toBe('simulator');
    expect(cfg.APP_TIMEZONE).toBe('Asia/Kolkata');
  });

  it('rejects a short JWT secret', () => {
    expect(() => loadConfig({ ...base, JWT_SECRET: 'short' })).toThrow(/JWT_SECRET/);
  });

  it('requires Razorpay keys when Razorpay is selected', () => {
    expect(() => loadConfig({ ...base, PAYMENT_PROVIDER: 'razorpay' })).toThrow(/RAZORPAY_KEY_ID/);
  });
});
