/** Payment provider port (ADR-007). Refund logic never talks to a provider directly. */

export type RefundResult =
  | { outcome: 'SUCCESSFUL' | 'PROCESSING'; providerRefundId: string; raw: unknown }
  | { outcome: 'FAILED'; error: string; raw: unknown }
  /** Timeout, network error or 5xx: we do NOT know whether the refund was created. */
  | { outcome: 'UNKNOWN'; error: string };

export type RefundLookup =
  | { found: true; status: 'SUCCESSFUL' | 'PROCESSING' | 'FAILED'; providerRefundId: string; raw: unknown }
  | { found: false };

export interface PaymentGateway {
  readonly provider: 'RAZORPAY' | 'FAKE';
  refund(input: { paymentId: string; amountPaise: bigint; idempotencyKey: string; notes: Record<string, string> }): Promise<RefundResult>;
  /** Finds a refund by our idempotency key (sent as the provider "receipt") or by provider ID. */
  findRefund(input: { paymentId: string; idempotencyKey: string; providerRefundId: string | null }): Promise<RefundLookup>;
}

export const PAYMENT_GATEWAYS = Symbol('PAYMENT_GATEWAYS');
export type PaymentGateways = Record<'RAZORPAY' | 'FAKE', PaymentGateway | null>;
