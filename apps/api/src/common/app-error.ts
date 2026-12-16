import type { ErrorCode } from '@otr/contracts';

const STATUS: Record<ErrorCode, number> = {
  VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  VERSION_CONFLICT: 412,
  INVALID_STATE_TRANSITION: 409,
  IDEMPOTENCY_KEY_REUSED: 422,
  IDEMPOTENCY_IN_PROGRESS: 409,
  RETURN_WINDOW_EXPIRED: 422,
  ITEM_NOT_RETURNABLE: 422,
  RETURN_QUANTITY_EXCEEDED: 409,
  EVIDENCE_REQUIRED: 422,
  REFUND_EXCEEDS_BALANCE: 422,
  PICKUP_NOT_SERVICEABLE: 422,
  ORDER_NOT_CANCELLABLE: 409,
  PAYMENT_NOT_CAPTURED: 422,
  OUT_OF_STOCK: 409,
  FILE_REJECTED: 422,
  PROVIDER_UNAVAILABLE: 503,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
};

/** Throw this from any service; the global filter turns it into the standard error body. */
export class AppError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.status = STATUS[code];
  }
}
