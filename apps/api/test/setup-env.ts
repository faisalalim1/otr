// Test environment: a separate database, JSON mail transport (no SMTP), temp upload dir.
import os from 'node:os';
import path from 'node:path';

const base = process.env.DATABASE_URL ?? 'postgres://otr:otr@localhost:5432/otr';
process.env.TEST_DATABASE_URL ??= base.replace(/\/[^/]+$/, '/otr_test');
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.JWT_SECRET ??= 'test-secret-0123456789abcdef0123456789';
process.env.NODE_ENV = 'test';
process.env.SMTP_HOST = 'json';
process.env.PAYMENT_PROVIDER = 'fake';
process.env.COURIER_PROVIDER = 'simulator';
process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec_test_secret';
process.env.UPLOAD_DIR = path.join(os.tmpdir(), 'otr-test-uploads');
