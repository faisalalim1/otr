import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../../common/app-error.js';
import { audit, type Actor, type Db } from '../../common/db-helpers.js';
import { CONFIG, DB } from '../../common/tokens.js';
import type { AppConfig } from '../../config.js';
import { fromPaise, toPaise } from '../../domain/money.js';
import { PAYMENT_GATEWAYS, type PaymentGateways } from '../../integrations/payments/payment-gateway.js';
import { RazorpayGateway } from '../../integrations/payments/razorpay.gateway.js';
import { notify, recomputeOrderStatus } from '../shared/workflow.js';

export const VerifyPaymentBody = z.object({
  razorpay_payment_id: z.string().min(1),
  razorpay_order_id: z.string().min(1),
  razorpay_signature: z.string().min(1),
});

/**
 * Demo checkout (dev only): pays for a seeded unpaid order so testers can create real
 * Razorpay test payments to refund. With PAYMENT_PROVIDER=fake it captures instantly.
 */
@Injectable()
export class PaymentsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly cfg: AppConfig,
    @Inject(PAYMENT_GATEWAYS) private readonly gateways: PaymentGateways,
  ) {}

  private async pendingPayment(customerId: string, orderNo: string) {
    const row = await this.db
      .selectFrom('order_payments as p')
      .innerJoin('orders as o', 'o.id', 'p.order_id')
      .select(['p.id', 'p.captured_amount', 'p.status', 'p.provider_order_id', 'o.id as order_id', 'o.grand_total', 'o.order_no', 'o.status as order_status'])
      .where('o.order_no', '=', orderNo)
      .where('o.customer_id', '=', customerId)
      .where('p.method', '!=', 'COD')
      .orderBy('p.created_at', 'desc')
      .executeTakeFirst();
    if (!row) throw new AppError('NOT_FOUND', 'Order not found.');
    if (row.status === 'CAPTURED') throw new AppError('INVALID_STATE_TRANSITION', 'This order is already paid.');
    // Items cancelled before paying are not charged for: the amount due is the total minus cancellations.
    const cancelled = await this.db.selectFrom('cancellations').select('refund_amount').where('order_id', '=', row.order_id).execute();
    const due = toPaise(row.grand_total) - cancelled.reduce((a, c) => a + toPaise(c.refund_amount), 0n);
    if (row.order_status === 'CANCELLED' || due <= 0n) throw new AppError('INVALID_STATE_TRANSITION', 'This order was cancelled, so there is nothing to pay.');
    return { ...row, grand_total: fromPaise(due) };
  }

  async start(customer: { id: string; name: string; email: string }, orderNo: string, actor: Actor) {
    const p = await this.pendingPayment(customer.id, orderNo);
    if (this.cfg.PAYMENT_PROVIDER === 'fake') {
      await this.db.transaction().execute(async (tx) => {
        await tx
          .updateTable('order_payments')
          .set({ provider: 'FAKE', provider_payment_id: `fake_pay_${randomBytes(7).toString('hex')}`, status: 'CAPTURED', captured_amount: p.grand_total, captured_at: new Date() })
          .where('id', '=', p.id)
          .where('status', '=', 'PENDING')
          .execute();
        await audit(tx, actor, 'payment.captured', { type: 'order', id: orderNo }, { after: { provider: 'FAKE', amount: p.grand_total } });
        await recomputeOrderStatus(tx, p.order_id, actor, 'Payment received');
        await notify(tx, 'order_placed', customer.id, { orderNo, amount: p.grand_total, cod: false }, `order_placed:${orderNo}`);
      });
      return { provider: 'FAKE' as const, paid: true };
    }
    const rzp = this.gateways.RAZORPAY as RazorpayGateway | null;
    if (!rzp) throw new AppError('PROVIDER_UNAVAILABLE', 'Online payment is not set up yet. Please choose cash on delivery or try again later.');

    // The customer may already have paid and then closed the tab before we heard about it.
    // Ask Razorpay before opening a second payment window, so nobody pays twice.
    if (p.provider_order_id) {
      const earlier = await rzp.orderPayments(p.provider_order_id).catch(() => []);
      const paid = earlier.find((x) => x.status === 'captured') ?? earlier.find((x) => x.status === 'authorized');
      if (paid) {
        if (paid.status === 'authorized') await rzp.capture(paid.id, BigInt(paid.amount));
        await this.recordCapture(p, paid, customer.id, orderNo, actor);
        return { provider: 'RAZORPAY' as const, paid: true, recovered: true };
      }
    }
    const razorpayOrderId = await rzp.createOrder(toPaise(p.grand_total), orderNo);
    await this.db.updateTable('order_payments').set({ provider: 'RAZORPAY', provider_order_id: razorpayOrderId }).where('id', '=', p.id).execute();
    return {
      provider: 'RAZORPAY' as const,
      paid: false,
      keyId: this.cfg.RAZORPAY_KEY_ID,
      razorpayOrderId,
      amountPaise: Number(toPaise(p.grand_total)),
      currency: 'INR',
      prefill: { name: customer.name, email: customer.email },
    };
  }

  async verify(customerId: string, orderNo: string, body: z.infer<typeof VerifyPaymentBody>, actor: Actor) {
    const p = await this.pendingPayment(customerId, orderNo);
    const rzp = this.gateways.RAZORPAY as RazorpayGateway | null;
    if (!rzp) throw new AppError('PROVIDER_UNAVAILABLE', 'Razorpay is not configured.');
    if (p.provider_order_id !== body.razorpay_order_id || !rzp.verifyCheckoutSignature(body.razorpay_order_id, body.razorpay_payment_id, body.razorpay_signature)) {
      throw new AppError('VALIDATION_FAILED', 'Payment could not be verified.');
    }
    const payment = await rzp.fetchPayment(body.razorpay_payment_id);
    // Capture exactly what the customer authorised (the amount is fixed by the Razorpay order they paid).
    if (payment.status === 'authorized') await rzp.capture(body.razorpay_payment_id, BigInt(payment.amount));
    else if (payment.status !== 'captured') throw new AppError('VALIDATION_FAILED', `Payment is ${payment.status}, not captured.`);
    await this.recordCapture(p, payment, customerId, orderNo, actor);
    return { provider: 'RAZORPAY' as const, paid: true };
  }

  /**
   * Records a Razorpay payment as received. The amount stored is what Razorpay actually took,
   * so a later refund can never exceed it. Safe to call twice: the payment is only recorded
   * while the row is still PENDING.
   */
  private async recordCapture(p: { id: string; order_id: string }, payment: { id: string; amount: number; method: string }, customerId: string, orderNo: string, actor: Actor) {
    const amount = fromPaise(BigInt(payment.amount));
    await this.db.transaction().execute(async (tx) => {
      await tx
        .updateTable('order_payments')
        .set({ provider: 'RAZORPAY', provider_payment_id: payment.id, status: 'CAPTURED', captured_amount: amount, captured_at: new Date(), method: payment.method === 'upi' ? 'UPI' : payment.method === 'wallet' ? 'WALLET' : payment.method === 'netbanking' ? 'NETBANKING' : 'CARD' })
        .where('id', '=', p.id)
        .where('status', '=', 'PENDING')
        .execute();
      await audit(tx, actor, 'payment.captured', { type: 'order', id: orderNo }, { after: { provider: 'RAZORPAY', paymentId: payment.id, amount } });
      await recomputeOrderStatus(tx, p.order_id, actor, 'Payment received');
      await notify(tx, 'order_placed', customerId, { orderNo, amount, cod: false }, `order_placed:${orderNo}`);
    });
  }
}
