/** Response shapes from the API (see apps/api/src/modules/**). */

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface OrderSummary {
  orderNo: string;
  status: string;
  placedAt: string;
  grandTotal: string;
  currency: string;
  itemCount: number;
  firstItemName: string | null;
  pendingPayment: boolean;
  customerName?: string;
  customerEmail?: string;
}

export interface TrackingEvent {
  status: string;
  providerStatus: string;
  description: string | null;
  location: string | null;
  eventAt: string;
}

export interface Shipment {
  id: string;
  direction: 'OUTBOUND' | 'RETURN';
  carrier: string;
  awb: string | null;
  status: string;
  exceptionStatus: string | null;
  eta: string | null;
  deliveredAt: string | null;
  lastEventAt: string | null;
  items: Array<{ orderItemId: string; quantity: number }>;
  events: TrackingEvent[];
}

export interface OrderItem {
  id: string;
  lineNo: number;
  sku: string;
  name: string;
  category: string;
  isReturnable: boolean;
  unitPrice: string;
  quantity: number;
  discount: string;
  tax: string;
  lineTotal: string;
  qty: { ordered: number; shipped: number; delivered: number; cancelled: number; inReturn: number; returned: number };
  cancellableQty: number;
}

export interface OrderDetail {
  orderNo: string;
  status: string;
  placedAt: string;
  currency: string;
  version: number;
  totals: { subtotal: string; discount: string; tax: string; shipping: string; grandTotal: string };
  customer?: { name: string; email: string; phone: string | null };
  shippingAddress: { name: string; line1: string; line2: string | null; city: string; state: string; pincode: string; phone: string };
  payment: {
    methods: Array<{ method: string; provider: string; status: string; amount: string; refunded: string }>;
    paid: string;
    refunded: string;
    pendingPayment: boolean;
    amountDue: string;
    cashOnDelivery: boolean;
  };
  items: OrderItem[];
  shipments: Shipment[];
  timeline: Array<{ from: string | null; to: string; note: string | null; at: string }>;
  returns: Array<{ returnNo: string; status: string; label: string; requestedAt: string; estimatedRefund: string }>;
  refunds: Array<{ refundNo: string; amount: string; status: string; sourceType: string; returnNo: string | null; createdAt: string; confirmedAt: string | null }>;
}

export interface Eligibility {
  orderNo: string;
  policy: { windowDays: number; timezone: string; autoApproveMaxAmount: string };
  addresses: Array<{ id: string; label: string; pincode: string; isDefault: boolean; pickupAvailable: boolean }>;
  items: Array<{
    orderItemId: string;
    name: string;
    sku: string;
    unitPrice: string;
    quantity: number;
    eligible: boolean;
    returnableQty: number;
    deadline: string | null;
    reason: string | null;
    message: string | null;
    estimatedRefundPerUnit: string;
  }>;
}

export interface Reason {
  code: string;
  label: string;
  evidenceRequired: boolean;
}

export interface ReturnSummary {
  returnNo: string;
  orderNo: string;
  status: string;
  label: string;
  method: 'PICKUP' | 'SELF_SHIP';
  requestedAt: string;
  updatedAt: string;
  estimatedRefund: string;
  units: number;
  customerName?: string;
  version: number;
}

export interface ReturnDetail {
  returnNo: string;
  orderNo: string;
  status: string;
  label: string;
  method: 'PICKUP' | 'SELF_SHIP';
  version: number;
  requestedAt: string;
  closedAt: string | null;
  estimatedRefund: string;
  decisionNote: string | null;
  rejectionReason: string | null;
  cancelReason: string | null;
  canCancel: boolean;
  customer?: { name: string; email: string; phone: string | null };
  pickupAddress: { name: string; line1: string; city: string; pincode: string; phone: string } | null;
  items: Array<{
    id: string;
    orderItemId: string;
    name: string;
    sku: string;
    unitPrice: string;
    quantityRequested: number;
    quantityApproved: number | null;
    quantityReceived: number | null;
    reasonCode: string;
    reasonLabel: string;
    comment: string | null;
    inspectionResult: 'PASS' | 'FAIL' | null;
    conditionCode?: string | null;
    inspectionNotes?: string | null;
    receiptNote?: string | null;
    receivedAt: string | null;
    refundAmount: string | null;
    evidence: Array<{ fileId: string; name: string; url: string }>;
  }>;
  pickups: Array<{ status: string; provider: string; providerRef?: string | null; awb: string | null; shipmentStatus: string | null; attempts: number; scheduledFor: string | null; lastError?: string | null }>;
  refund: { refundNo: string; amount: string; status: string; createdAt: string; confirmedAt: string | null; failureReason?: string | null } | null;
  timeline: Array<{ from: string | null; to: string; label: string; actor: string; note: string | null; at: string }>;
}

export interface RefundSummary {
  refundNo: string;
  amount: string;
  currency: string;
  status: string;
  sourceType: 'RETURN' | 'CANCELLATION';
  failureReason: string | null;
  manualReference: string | null;
  confirmedAt: string | null;
  createdAt: string;
  version: number;
  orderNo: string;
  returnNo: string | null;
  cancellationNo: string | null;
}

export interface RefundDetail extends RefundSummary {
  attempts: Array<{ attempt_no: number; amount: string; status: string; provider_refund_id: string | null; error: string | null; sent_at: string | null; created_at: string; method: string; provider: string }>;
}

export interface AuditEntry {
  id: string;
  action: string;
  entity_type: string;
  entity_id: string;
  actor_role: string;
  actor_name: string | null;
  before: unknown;
  after: unknown;
  reason: string | null;
  occurred_at: string;
  correlation_id: string | null;
}

export type QueueId = 'review' | 'pickup' | 'warehouse' | 'refund' | 'closed';
export type QueueCounts = Record<QueueId | 'all', { count: number; oldestAt: string | null }>;
export interface Dashboard {
  generatedAt: string;
  queues: QueueCounts;
  refundsNeedingAction: Record<'failed' | 'unknown' | 'bankTransfer', { count: number; amount: string }>;
  last30Days: {
    returnsRequested: number;
    refundsCompleted: number;
    refundedAmount: string;
    avgHoursToRefund: number | null;
    deliveredOrders: number;
    ordersWithReturn: number;
    returnRatePct: number | null;
  };
  topReasons: Array<{ code: string; label: string; units: number }>;
}
export interface ReturnNote {
  id: string;
  body: string;
  authorName: string;
  authorRole: string;
  createdAt: string;
}
export interface Policy {
  version: number;
  windowDays: number;
  dayType: 'CALENDAR' | 'BUSINESS';
  autoApproveMaxAmount: string;
  manualReviewReasons: string[];
  nonReturnableCategories: string[];
  maxPickupAttempts: number;
  timezone: string;
  publishedAt: string;
  reasons: Array<{ code: string; label: string }>;
}
export interface PublicTracking {
  orderNo: string;
  status: string;
  placedAt: string;
  pendingPayment: boolean;
  deliverTo: { city: string };
  items: Array<{ name: string; quantity: number; qty: OrderItem['qty'] }>;
  shipments: Array<{
    status: string;
    exceptionStatus: string | null;
    awb: string | null;
    eta: string | null;
    deliveredAt: string | null;
    lastEventAt: string | null;
    items: Array<{ name: string; quantity: number }>;
    events: Array<{ status: string; description: string | null; location: string | null; eventAt: string }>;
  }>;
}

export interface Product {
  id: string;
  sku: string;
  name: string;
  description: string | null;
  category: string;
  price: string;
  isReturnable: boolean;
  inStock: boolean;
  maxQuantity: number;
}
export interface Catalogue {
  shipping: { fee: string; freeFrom: string; codLimit: string };
  items: Product[];
}
export interface AdminProduct {
  id: string;
  sku: string;
  name: string;
  description: string | null;
  category: string;
  price: string;
  stock: number;
  isReturnable: boolean;
  isActive: boolean;
}
export interface Address {
  id: string;
  name: string;
  line1: string;
  line2: string | null;
  city: string;
  state: string;
  pincode: string;
  phone: string;
  isDefault: boolean;
}
