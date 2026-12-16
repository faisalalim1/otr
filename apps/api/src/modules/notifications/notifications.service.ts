import { Inject, Injectable, Logger } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';
import { CONFIG, DB } from '../../common/tokens.js';
import type { AppConfig } from '../../config.js';
import type { Db } from '../../common/db-helpers.js';
import type { Template } from '../shared/workflow.js';

type Data = Record<string, unknown>;
const money = (v: unknown) => `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;

/** Subject + body for each template. Plain language, no internal state names. */
const TEMPLATES: Record<Template, (d: Data) => { subject: string; text: string }> = {
  order_placed: (d) => ({
    subject: `Order ${d.orderNo} confirmed`,
    text: d.cod
      ? `Thanks for your order. Please keep ${money(d.amount)} ready to pay in cash when it arrives. We'll email you when it ships.`
      : `Thanks, we've received your payment of ${money(d.amount)}. We'll email you when your order ships.`,
  }),
  order_shipped: (d) => ({ subject: `Order ${d.orderNo} has shipped`, text: `Your order is on its way. Tracking number: ${d.awb}. You can follow it from My Orders, or without signing in on the tracking page.` }),
  order_cancelled: (d) => ({ subject: `Order ${d.orderNo}: items cancelled`, text: `We've cancelled the items you asked for (${d.cancellationNo}). ${Number(d.amount) > 0 ? `A refund of ${money(d.amount)} is on its way.` : ''}` }),
  return_requested: (d) => ({ subject: `Return ${d.returnNo} received`, text: `We've received your return request for order ${d.orderNo}. We'll let you know when it's approved.` }),
  return_approved: (d) => ({ subject: `Return ${d.returnNo} approved`, text: d.method === 'PICKUP' ? `Your return is approved. We're booking a courier pickup and will send the date shortly.` : `Your return is approved. Please pack the item with the return number ${d.returnNo} and send it to our returns warehouse.` }),
  return_rejected: (d) => ({ subject: `Return ${d.returnNo} could not be approved`, text: `We're sorry, we couldn't approve this return. Reason: ${d.reason}` }),
  return_cancelled: (d) => ({ subject: `Return ${d.returnNo} cancelled`, text: `Your return has been cancelled as requested. The item can still be returned within its return window.` }),
  pickup_scheduled: (d) => ({ subject: `Pickup booked for return ${d.returnNo}`, text: `A courier will collect your return on ${d.date}. Tracking number: ${d.awb}. Please keep the item packed and ready.` }),
  pickup_failed: (d) => ({ subject: `Pickup ${d.cancelled ? 'unsuccessful — return cancelled' : 'missed'} for ${d.returnNo}`, text: d.cancelled ? `The courier couldn't collect your return after ${d.attempts} attempts, so it has been cancelled. You can request a new return or choose self-ship.` : `The courier couldn't collect your return today. They'll try again on the next working day.` }),
  return_received: (d) => ({ subject: `We've received return ${d.returnNo}`, text: `Your return has reached our warehouse. We'll check the item and start your refund.` }),
  return_sent_back: (d) => ({ subject: `Return ${d.returnNo}: item didn't pass our check`, text: `The returned item didn't pass inspection, so we can't refund it. We'll send it back to you.` }),
  refund_initiated: (d) => ({ subject: `Refund ${d.refundNo} started`, text: `We've started a refund of ${money(d.amount)} to your original payment method. Banks usually take 5–7 working days.` }),
  refund_successful: (d) => ({ subject: `Refund ${d.refundNo} completed`, text: `Your refund of ${money(d.amount)} has been sent to your original payment method.` }),
  shipment_out_for_delivery: (d) => ({ subject: `Order ${d.orderNo} is out for delivery`, text: `Your package (${d.awb}) is out for delivery today.` }),
  shipment_delivered: (d) => ({ subject: `Order ${d.orderNo} delivered`, text: `Your package (${d.awb}) has been delivered. Not happy with something? You can start a return from My Orders.` }),
  shipment_delayed: (d) => ({ subject: `Order ${d.orderNo} is delayed`, text: `Your package (${d.awb}) is running late. We'll keep you posted.` }),
};

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Where the email's button goes: the return or order the message is about. */
export function emailLink(appUrl: string, data: Data): { url: string; label: string } {
  const base = appUrl.replace(/\/+$/, '');
  if (typeof data.returnNo === 'string') return { url: `${base}/returns/${encodeURIComponent(data.returnNo)}`, label: 'View your return' };
  if (typeof data.orderNo === 'string') return { url: `${base}/orders/${encodeURIComponent(data.orderNo)}`, label: 'View your order' };
  return { url: `${base}/returns`, label: 'View your returns' };
}

/** HTML version of an email. Every value is escaped: the text can contain words typed by staff or customers. */
export function renderEmailHtml(input: { name: string; subject: string; text: string; url: string; label: string }): string {
  const e = escapeHtml;
  return `<!doctype html>
<html lang="en">
<body style="margin:0;padding:24px;background:#f4f5f2;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#1c2230;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border:1px solid #d9dcd5;border-radius:12px;">
      <tr><td style="padding:24px 28px 0;font-weight:700;font-size:15px;">Orders &amp; Returns</td></tr>
      <tr><td style="padding:20px 28px 0;font-size:20px;font-weight:600;line-height:1.3;">${e(input.subject)}</td></tr>
      <tr><td style="padding:14px 28px 0;font-size:15px;line-height:1.55;color:#4a5263;">Hi ${e(input.name)},<br><br>${e(input.text)}</td></tr>
      <tr><td style="padding:22px 28px 28px;"><a href="${e(input.url)}" style="display:inline-block;background:#3546c8;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:11px 18px;border-radius:6px;">${e(input.label)}</a></td></tr>
    </table>
    <p style="max-width:520px;margin:14px auto 0;font-size:12px;color:#6a7180;">You're getting this email because of an order placed with us.</p>
  </td></tr></table>
</body>
</html>`;
}

@Injectable()
export class NotificationsService {
  private readonly log = new Logger('Notifications');
  private transporter: Transporter | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  private mailer(): Transporter {
    this.transporter ??=
      this.cfg.SMTP_HOST === 'json'
        ? nodemailer.createTransport({ jsonTransport: true }) // tests / offline dev: render but don't send
        : nodemailer.createTransport({
            host: this.cfg.SMTP_HOST,
            port: this.cfg.SMTP_PORT,
            secure: this.cfg.SMTP_SECURE,
            ...(this.cfg.SMTP_USER ? { auth: { user: this.cfg.SMTP_USER, pass: this.cfg.SMTP_PASS } } : {}),
          });
    return this.transporter;
  }

  /** Worker: sends one email at most once per dedupe key. */
  async send(input: { template: Template; userId: string; data: Data; dedupeKey: string }, transport: Pick<Transporter, 'sendMail'> = this.mailer()) {
    const user = await this.db.selectFrom('users').select(['email', 'name']).where('id', '=', input.userId).executeTakeFirst();
    if (!user) return;
    const render = TEMPLATES[input.template];
    if (!render) return;
    const { subject, text } = render(input.data);
    const row = await this.db
      .insertInto('notifications')
      .values({ dedupe_key: input.dedupeKey, user_id: input.userId, template: input.template, to_address: user.email, subject, status: 'PENDING' })
      .onConflict((oc) => oc.column('dedupe_key').doNothing())
      .returning('id')
      .executeTakeFirst();
    const existing = row
      ? null
      : await this.db.selectFrom('notifications').select(['id', 'status']).where('dedupe_key', '=', input.dedupeKey).executeTakeFirst();
    if (existing?.status === 'SENT') return; // already sent
    const id = row?.id ?? existing!.id;
    try {
      const link = emailLink(this.cfg.APP_URL, input.data);
      await transport.sendMail({
        from: this.cfg.MAIL_FROM,
        to: user.email,
        subject,
        text: `Hi ${user.name},\n\n${text}\n\n${link.label}: ${link.url}\n\n— Orders & Returns`,
        html: renderEmailHtml({ name: user.name, subject, text, ...link }),
      });
      await this.db.updateTable('notifications').set({ status: 'SENT', sent_at: new Date(), error: null }).where('id', '=', id).execute();
    } catch (err) {
      await this.db.updateTable('notifications').set({ status: 'FAILED', error: (err as Error).message.slice(0, 300) }).where('id', '=', id).execute();
      throw err;
    }
  }

  list(userId?: string, limit = 50) {
    let q = this.db.selectFrom('notifications').select(['template', 'to_address', 'subject', 'status', 'created_at', 'sent_at']).orderBy('created_at', 'desc').limit(limit);
    if (userId) q = q.where('user_id', '=', userId);
    return q.execute();
  }
}
