/**
 * Checks the outside services this app talks to, using the settings in .env:
 *
 *   pnpm check:integrations                      test the email login and the Razorpay keys
 *   pnpm check:integrations -- --send-to=a@b.c   also send one test email to that address
 *
 * It only reads: no order, payment or refund is created. Secrets are never printed.
 */
import { pathToFileURL } from 'node:url';
import nodemailer from 'nodemailer';
import { loadConfig, type AppConfig } from '../config.js';

type Result = { name: string; ok: boolean; detail: string };

/** Email: can we log in to the SMTP server, and (optionally) does a message go out? */
export async function checkEmail(cfg: AppConfig, sendTo?: string): Promise<Result> {
  const name = 'Email';
  const local = ['localhost', '127.0.0.1', 'mailpit'].includes(cfg.SMTP_HOST);
  const transport = nodemailer.createTransport({
    host: cfg.SMTP_HOST,
    port: cfg.SMTP_PORT,
    secure: cfg.SMTP_SECURE,
    ...(cfg.SMTP_USER ? { auth: { user: cfg.SMTP_USER, pass: cfg.SMTP_PASS } } : {}),
    connectionTimeout: 10_000,
  });
  try {
    await transport.verify();
    if (sendTo) {
      await transport.sendMail({
        from: cfg.MAIL_FROM,
        to: sendTo,
        subject: 'Orders & Returns: test email',
        text: 'If you can read this, email delivery is set up correctly.',
      });
    }
    const where = `${cfg.SMTP_HOST}:${cfg.SMTP_PORT}`;
    if (local) return { name, ok: true, detail: `Connected to ${where}. This is the local test inbox (Mailpit): emails are caught there and NOT delivered to real addresses.` };
    return { name, ok: true, detail: `Logged in to ${where} as ${cfg.SMTP_USER ?? '(no login)'}.${sendTo ? ` Test email sent to ${sendTo}: check the inbox and spam folder.` : ' Add --send-to=you@example.com to send a test email.'}` };
  } catch (err) {
    return { name, ok: false, detail: `Could not use ${cfg.SMTP_HOST}:${cfg.SMTP_PORT}: ${(err as Error).message}` };
  } finally {
    transport.close();
  }
}

/** Razorpay: are the keys accepted, and are they test keys? */
export async function checkRazorpay(cfg: AppConfig, fetchImpl: typeof fetch = fetch): Promise<Result> {
  const name = 'Razorpay';
  if (cfg.PAYMENT_PROVIDER !== 'razorpay') {
    return { name, ok: true, detail: 'Not in use: PAYMENT_PROVIDER=fake, so payments are simulated and no money or test payment is involved.' };
  }
  const id = cfg.RAZORPAY_KEY_ID!;
  const mode = id.startsWith('rzp_test_') ? 'TEST mode' : id.startsWith('rzp_live_') ? 'LIVE mode (real money)' : 'unknown mode';
  try {
    const res = await fetchImpl('https://api.razorpay.com/v1/payments?count=1', {
      headers: { Authorization: `Basic ${Buffer.from(`${id}:${cfg.RAZORPAY_KEY_SECRET}`).toString('base64')}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 401) return { name, ok: false, detail: 'Razorpay refused the keys. Check RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET (they are a pair: regenerate both if unsure).' };
    if (!res.ok) return { name, ok: false, detail: `Razorpay answered ${res.status}. Try again in a minute.` };
    const hook = cfg.RAZORPAY_WEBHOOK_SECRET ? 'Webhook secret is set.' : 'No webhook secret set (optional: refunds are also confirmed by polling).';
    return { name, ok: true, detail: `Keys accepted, ${mode}. ${hook}` };
  } catch (err) {
    return { name, ok: false, detail: `Could not reach Razorpay: ${(err as Error).message}` };
  }
}

async function main() {
  const cfg = loadConfig();
  const sendTo = process.argv.find((a) => a.startsWith('--send-to='))?.slice('--send-to='.length);
  if (sendTo && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(sendTo)) throw new Error(`--send-to needs an email address, got "${sendTo}"`);
  const results = [await checkEmail(cfg, sendTo), await checkRazorpay(cfg)];
  for (const r of results) console.log(`${r.ok ? 'OK  ' : 'FAIL'}  ${r.name}: ${r.detail}`);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}

// Run only when started directly (not when imported by a test).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`FAIL  ${(err as Error).message}`);
    process.exit(1);
  });
}
