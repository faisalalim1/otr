import { z } from 'zod';

/** Lifecycle states agreed in the architecture review (§5). Implemented from Sprint 1. */
export const ReturnStatus = z.enum([
  'REQUESTED',
  'PENDING_REVIEW',
  'APPROVED',
  'REJECTED',
  'PICKUP_SCHEDULED',
  'PICKUP_FAILED',
  'PICKED_UP',
  'RECEIVED',
  'INSPECTED',
  'REFUND_PENDING',
  'COMPLETED',
  'SENT_BACK',
  'CANCELLED',
]);
export type ReturnStatus = z.infer<typeof ReturnStatus>;

export const ShipmentStatus = z.enum([
  'CREATED',
  'PICKED_UP',
  'IN_TRANSIT',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'DELAYED',
  'FAILED_ATTEMPT',
  'RTO',
  'LOST',
]);
export type ShipmentStatus = z.infer<typeof ShipmentStatus>;

/** A late event with a lower rank never moves a shipment backwards. */
export const SHIPMENT_STATUS_RANK: Record<ShipmentStatus, number> = {
  CREATED: 10,
  PICKED_UP: 30,
  IN_TRANSIT: 40,
  DELAYED: 40,
  FAILED_ATTEMPT: 45,
  OUT_FOR_DELIVERY: 50,
  RTO: 80,
  LOST: 85,
  DELIVERED: 90,
};

export const RefundStatus = z.enum([
  'PENDING',
  'PROCESSING',
  'SUCCESSFUL',
  'FAILED',
  'UNKNOWN',
  'PENDING_MANUAL',
]);
export type RefundStatus = z.infer<typeof RefundStatus>;

/** Plain labels customers see; internal states map onto 6 of them. */
export const RETURN_CUSTOMER_LABEL: Record<ReturnStatus, string> = {
  REQUESTED: 'Requested',
  PENDING_REVIEW: 'Requested',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  PICKUP_SCHEDULED: 'Pickup scheduled',
  PICKUP_FAILED: 'Pickup scheduled',
  PICKED_UP: 'On its way back',
  RECEIVED: 'Being checked',
  INSPECTED: 'Being checked',
  REFUND_PENDING: 'Being checked',
  COMPLETED: 'Refund issued',
  SENT_BACK: 'Closed',
  CANCELLED: 'Cancelled',
};
