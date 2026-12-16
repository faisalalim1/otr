import { z } from 'zod';

/**
 * All configuration comes from environment variables, validated at start-up.
 * Secrets (Razorpay, Shiprocket) are optional until their sprint items land;
 * the provider switches pick a fake/simulator when keys are missing.
 */
const Env = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().url(),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  /** Where customers open the web app; used for the links in emails. */
  APP_URL: z.string().url().default('http://localhost:5173'),
  APP_TIMEZONE: z.string().default('Asia/Kolkata'),

  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().int().default(1025),
  /** Leave empty for Mailpit. Set both to send real email through any SMTP provider. */
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  /** true for port 465 (implicit TLS); false for 587/25, which upgrade with STARTTLS. */
  SMTP_SECURE: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  MAIL_FROM: z.string().default('Returns MVP <no-reply@otr.local>'),

  PAYMENT_PROVIDER: z.enum(['fake', 'razorpay']).default('fake'),
  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),

  COURIER_PROVIDER: z.enum(['simulator', 'shiprocket']).default('simulator'),
  SHIPROCKET_EMAIL: z.string().optional(),
  SHIPROCKET_PASSWORD: z.string().optional(),
  SHIPROCKET_WEBHOOK_TOKEN: z.string().optional(),
  SIMULATOR_WEBHOOK_SECRET: z.string().default('dev-simulator-secret'),

  UPLOAD_DIR: z.string().default('./data/uploads'),
  /** Folder holding the built web app. Set only when the API should serve the site itself (single-container hosting). */
  WEB_DIR: z.string().optional(),
  WAREHOUSE_NAME: z.string().default('Returns Warehouse'),
  WAREHOUSE_LINE1: z.string().default('Plot 12, KIADB Industrial Area'),
  WAREHOUSE_CITY: z.string().default('Bengaluru'),
  WAREHOUSE_STATE: z.string().default('Karnataka'),
  WAREHOUSE_PINCODE: z.string().default('562114'),
  WAREHOUSE_PHONE: z.string().default('9000000000'),
});

export type AppConfig = z.infer<typeof Env> & { version: string };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration:\n${problems}`);
  }
  const cfg = parsed.data;
  if (cfg.PAYMENT_PROVIDER === 'razorpay' && (!cfg.RAZORPAY_KEY_ID || !cfg.RAZORPAY_KEY_SECRET)) {
    throw new Error('PAYMENT_PROVIDER=razorpay needs RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET');
  }
  if (!!cfg.SMTP_USER !== !!cfg.SMTP_PASS) throw new Error('Set both SMTP_USER and SMTP_PASS, or neither');
  if (cfg.COURIER_PROVIDER === 'shiprocket' && (!cfg.SHIPROCKET_EMAIL || !cfg.SHIPROCKET_PASSWORD)) {
    throw new Error('COURIER_PROVIDER=shiprocket needs SHIPROCKET_EMAIL and SHIPROCKET_PASSWORD');
  }
  return { ...cfg, version: process.env.npm_package_version ?? '0.1.0' };
}
