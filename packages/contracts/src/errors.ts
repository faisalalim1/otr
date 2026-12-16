import { z } from 'zod';

/** Every error code the API can return. Shared by API and web so both stay in sync. */
export const ErrorCode = z.enum([
  'VALIDATION_FAILED',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'VERSION_CONFLICT',
  'INVALID_STATE_TRANSITION',
  'IDEMPOTENCY_KEY_REUSED',
  'IDEMPOTENCY_IN_PROGRESS',
  'RETURN_WINDOW_EXPIRED',
  'ITEM_NOT_RETURNABLE',
  'RETURN_QUANTITY_EXCEEDED',
  'EVIDENCE_REQUIRED',
  'REFUND_EXCEEDS_BALANCE',
  'PICKUP_NOT_SERVICEABLE',
  'ORDER_NOT_CANCELLABLE',
  'PAYMENT_NOT_CAPTURED',
  'OUT_OF_STOCK',
  'FILE_REJECTED',
  'PROVIDER_UNAVAILABLE',
  'RATE_LIMITED',
  'INTERNAL_ERROR',
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

/** Standard error body (review doc §6). */
export const ApiErrorBody = z.object({
  error: z.object({
    code: ErrorCode,
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
    correlationId: z.string(),
  }),
});
export type ApiErrorBody = z.infer<typeof ApiErrorBody>;
