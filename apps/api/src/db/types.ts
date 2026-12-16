import type { ColumnType, Generated, Insertable, Selectable } from 'kysely';

/**
 * Kysely table types — keep in step with apps/api/migrations/*.sql.
 * NUMERIC columns are strings (see db.ts); never convert money to a JS number for arithmetic.
 */
type Ts = ColumnType<Date, Date | string | undefined, Date | string>;
type TsNullable = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
type Money = ColumnType<string, string | number, string | number>;
type MoneyDefault = ColumnType<string, string | number | undefined, string | number>;
type Json = ColumnType<unknown, string | undefined, string>;
type JsonNullable = ColumnType<unknown | null, string | null | undefined, string | null>;

export interface SchemaMigrationsTable { name: string; applied_at: Generated<Date> }

export interface UsersTable {
  id: Generated<string>;
  email: string;
  name: string;
  phone: string | null;
  password_hash: string;
  role: 'CUSTOMER' | 'SUPPORT' | 'WAREHOUSE' | 'LOGISTICS' | 'FINANCE' | 'ADMIN';
  created_at: Generated<Date>;
}

export interface AddressesTable {
  id: Generated<string>;
  user_id: string;
  name: string;
  line1: string;
  line2: string | null;
  city: string;
  state: string;
  pincode: string;
  phone: string;
  is_default: Generated<boolean>;
  created_at: Generated<Date>;
}

export interface ServiceablePincodesTable { pincode: string; pickup_available: boolean }
export interface AppSettingsTable { key: string; value: string; updated_at: Generated<Date> }

export interface OrdersTable {
  id: Generated<string>;
  order_no: string;
  customer_id: string;
  status: string;
  currency: Generated<string>;
  subtotal: Money;
  discount_total: MoneyDefault;
  tax_total: MoneyDefault;
  shipping_total: MoneyDefault;
  grand_total: Money;
  shipping_address_id: string;
  placed_at: Ts;
  version: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface OrderItemsTable {
  id: Generated<string>;
  order_id: string;
  line_no: number;
  sku: string;
  product_name: string;
  category_code: string;
  is_returnable: Generated<boolean>;
  unit_price: Money;
  quantity: number;
  discount_amount: MoneyDefault;
  tax_amount: MoneyDefault;
  line_total: Money;
}

export interface OrderItemLedgerTable {
  order_item_id: string;
  ordered_qty: number;
  shipped_qty: Generated<number>;
  delivered_qty: Generated<number>;
  cancelled_qty: Generated<number>;
  active_return_qty: Generated<number>;
  returned_qty: Generated<number>;
  refunded_units: Generated<number>;
}

export interface OrderPaymentsTable {
  id: Generated<string>;
  order_id: string;
  method: 'CARD' | 'UPI' | 'NETBANKING' | 'WALLET' | 'COD';
  provider: 'RAZORPAY' | 'FAKE' | 'COD';
  provider_payment_id: string | null;
  provider_order_id: string | null;
  status: 'PENDING' | 'CAPTURED' | 'FAILED';
  captured_amount: MoneyDefault;
  refunded_amount: MoneyDefault;
  captured_at: TsNullable;
  created_at: Generated<Date>;
}

export interface OrderStatusHistoryTable {
  id: Generated<string>;
  order_id: string;
  from_status: string | null;
  to_status: string;
  actor_id: string | null;
  note: string | null;
  at: Generated<Date>;
}

export interface CancellationsTable {
  id: Generated<string>;
  cancellation_no: string;
  order_id: string;
  requested_by: string;
  reason: string;
  refund_amount: Money;
  created_at: Generated<Date>;
}

export interface CancellationItemsTable {
  cancellation_id: string;
  order_item_id: string;
  quantity: number;
  refund_amount: Money;
}

export interface ShipmentsTable {
  id: Generated<string>;
  order_id: string;
  direction: 'OUTBOUND' | 'RETURN';
  return_id: string | null;
  carrier: string;
  awb: string | null;
  provider_shipment_id: string | null;
  status: string;
  status_rank: Generated<number>;
  exception_status: string | null;
  eta: TsNullable;
  delivered_at: TsNullable;
  last_event_at: TsNullable;
  version: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface ShipmentItemsTable { shipment_id: string; order_item_id: string; quantity: number }

export interface TrackingEventsTable {
  id: Generated<string>;
  shipment_id: string;
  dedupe_key: string;
  provider_status: string;
  status: string;
  description: string | null;
  location: string | null;
  event_at: Ts;
  received_at: Generated<Date>;
}

export interface ReturnPoliciesTable {
  id: Generated<string>;
  version: number;
  window_days: number;
  day_type: Generated<'CALENDAR' | 'BUSINESS'>;
  cutoff_inclusive: Generated<boolean>;
  timezone: Generated<string>;
  auto_approve_max_amount: Money;
  manual_review_reasons: Generated<string[]>;
  non_returnable_categories: Generated<string[]>;
  max_pickup_attempts: Generated<number>;
  is_active: Generated<boolean>;
  published_at: Generated<Date>;
}

export interface ReturnReasonsTable {
  code: string;
  label: string;
  evidence_required: Generated<boolean>;
  is_active: Generated<boolean>;
  sort_order: Generated<number>;
}

export interface ReturnsTable {
  id: Generated<string>;
  return_no: string;
  order_id: string;
  customer_id: string;
  policy_id: string;
  status: string;
  method: 'PICKUP' | 'SELF_SHIP';
  pickup_address_id: string | null;
  estimated_refund: Money;
  decision_note: string | null;
  rejection_reason: string | null;
  cancel_reason: string | null;
  decided_by: string | null;
  decided_at: TsNullable;
  requested_at: Generated<Date>;
  closed_at: TsNullable;
  version: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface ReturnItemsTable {
  id: Generated<string>;
  return_id: string;
  order_item_id: string;
  quantity_requested: number;
  quantity_approved: number | null;
  quantity_received: number | null;
  reason_code: string;
  comment: string | null;
  inspection_result: 'PASS' | 'FAIL' | null;
  refund_amount: ColumnType<string | null, string | number | null | undefined, string | number | null>;
}

export interface UploadsTable {
  id: Generated<string>;
  owner_id: string;
  file_key: string;
  original_name: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  return_item_id: string | null;
  created_at: Generated<Date>;
}

export interface ReturnStatusHistoryTable {
  id: Generated<string>;
  return_id: string;
  from_status: string | null;
  to_status: string;
  actor_id: string | null;
  actor_type: 'CUSTOMER' | 'STAFF' | 'SYSTEM' | 'COURIER' | 'PROVIDER';
  note: string | null;
  at: Generated<Date>;
}

export interface PickupsTable {
  id: Generated<string>;
  return_id: string;
  provider: string;
  provider_ref: string | null;
  shipment_id: string | null;
  status: 'REQUESTED' | 'SCHEDULED' | 'PICKED_UP' | 'FAILED' | 'CANCELLED';
  attempt_count: Generated<number>;
  scheduled_for: ColumnType<string | null, string | null | undefined, string | null>;
  last_error: string | null;
  version: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface ReceiptsTable {
  return_item_id: string;
  quantity_received: number;
  note: string | null;
  received_by: string;
  received_at: Generated<Date>;
}

export interface InspectionsTable {
  return_item_id: string;
  result: 'PASS' | 'FAIL';
  condition_code: string;
  notes: string | null;
  inspector_id: string;
  inspected_at: Generated<Date>;
}

export interface RefundsTable {
  id: Generated<string>;
  refund_no: string;
  order_id: string;
  source_type: 'RETURN' | 'CANCELLATION';
  return_id: string | null;
  cancellation_id: string | null;
  amount: Money;
  currency: Generated<string>;
  status: string;
  failure_reason: string | null;
  manual_reference: string | null;
  initiated_by: string | null;
  confirmed_at: TsNullable;
  version: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface RefundAttemptsTable {
  id: Generated<string>;
  refund_id: string;
  order_payment_id: string;
  attempt_no: number;
  amount: Money;
  idempotency_key: string;
  provider_refund_id: string | null;
  status: string;
  error: string | null;
  last_response: JsonNullable;
  sent_at: TsNullable;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface FakeProviderRefundsTable {
  provider_refund_id: string;
  payment_id: string;
  idempotency_key: string;
  amount_paise: ColumnType<string, number | string, number | string>;
  status: string;
  created_at: Generated<Date>;
}

export interface IdempotencyKeysTable {
  user_id: string;
  route: string;
  key: string;
  request_hash: string;
  status: 'IN_PROGRESS' | 'COMPLETED';
  response_status: number | null;
  response_body: JsonNullable;
  created_at: Generated<Date>;
}

export interface WebhookEventsTable {
  id: Generated<string>;
  provider: string;
  external_event_id: string;
  event_type: string | null;
  payload: Json;
  status: Generated<'RECEIVED' | 'PROCESSED' | 'IGNORED' | 'FAILED'>;
  error: string | null;
  received_at: Generated<Date>;
  processed_at: TsNullable;
}

export interface OutboxEventsTable {
  id: Generated<string>;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  payload: Json;
  created_at: Generated<Date>;
  published_at: TsNullable;
  attempts: Generated<number>;
  last_error: string | null;
}

export interface AuditLogsTable {
  id: Generated<string>;
  actor_id: string | null;
  actor_role: string;
  action: string;
  entity_type: string;
  entity_id: string;
  before: JsonNullable;
  after: JsonNullable;
  reason: string | null;
  correlation_id: string | null;
  occurred_at: Generated<Date>;
  prev_hash: string | null;
  hash: string;
}

export interface NotificationsTable {
  id: Generated<string>;
  dedupe_key: string;
  user_id: string | null;
  channel: Generated<string>;
  template: string;
  to_address: string;
  subject: string;
  status: 'PENDING' | 'SENT' | 'FAILED';
  error: string | null;
  created_at: Generated<Date>;
  sent_at: TsNullable;
}

export interface ProductsTable {
  id: Generated<string>;
  sku: string;
  name: string;
  description: string | null;
  category_code: string;
  price: Money;
  is_returnable: Generated<boolean>;
  is_active: Generated<boolean>;
  stock: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface ReturnNotesTable {
  id: Generated<string>;
  return_id: string;
  author_id: string;
  body: string;
  created_at: Generated<Date>;
}

export interface RateLimitsTable {
  key: string;
  count: number;
  expires_at: Ts;
}

export interface Database {
  schema_migrations: SchemaMigrationsTable;
  users: UsersTable;
  addresses: AddressesTable;
  serviceable_pincodes: ServiceablePincodesTable;
  app_settings: AppSettingsTable;
  orders: OrdersTable;
  order_items: OrderItemsTable;
  order_item_ledger: OrderItemLedgerTable;
  order_payments: OrderPaymentsTable;
  order_status_history: OrderStatusHistoryTable;
  cancellations: CancellationsTable;
  cancellation_items: CancellationItemsTable;
  shipments: ShipmentsTable;
  shipment_items: ShipmentItemsTable;
  tracking_events: TrackingEventsTable;
  return_policies: ReturnPoliciesTable;
  return_reasons: ReturnReasonsTable;
  returns: ReturnsTable;
  return_items: ReturnItemsTable;
  uploads: UploadsTable;
  return_status_history: ReturnStatusHistoryTable;
  pickups: PickupsTable;
  receipts: ReceiptsTable;
  inspections: InspectionsTable;
  refunds: RefundsTable;
  refund_attempts: RefundAttemptsTable;
  fake_provider_refunds: FakeProviderRefundsTable;
  idempotency_keys: IdempotencyKeysTable;
  webhook_events: WebhookEventsTable;
  outbox_events: OutboxEventsTable;
  audit_logs: AuditLogsTable;
  notifications: NotificationsTable;
  return_notes: ReturnNotesTable;
  rate_limits: RateLimitsTable;
  products: ProductsTable;
}

export type Order = Selectable<OrdersTable>;
export type OrderItem = Selectable<OrderItemsTable>;
export type ReturnRow = Selectable<ReturnsTable>;
export type ReturnItem = Selectable<ReturnItemsTable>;
export type Refund = Selectable<RefundsTable>;
export type RefundAttempt = Selectable<RefundAttemptsTable>;
export type Shipment = Selectable<ShipmentsTable>;
export type Policy = Selectable<ReturnPoliciesTable>;
export type NewAudit = Insertable<AuditLogsTable>;
