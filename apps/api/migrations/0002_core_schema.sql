-- BL-01 Core schema (ERD v3 from the architecture review, MVP subset).
-- Rules that protect money and quantities are enforced here, not only in code.

-- ───────────── Identity ─────────────
CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE CHECK (email = lower(email)),
  name          text NOT NULL,
  phone         text,
  password_hash text NOT NULL,
  role          text NOT NULL CHECK (role IN ('CUSTOMER','SUPPORT','WAREHOUSE','LOGISTICS','FINANCE','ADMIN')),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE addresses (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id),
  name        text NOT NULL,
  line1       text NOT NULL,
  line2       text,
  city        text NOT NULL,
  state       text NOT NULL,
  pincode     text NOT NULL CHECK (pincode ~ '^[1-9][0-9]{5}$'),
  phone       text NOT NULL,
  is_default  boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX addresses_user_idx ON addresses(user_id);

-- Used by the courier simulator for pickup serviceability (Shiprocket answers via its API).
CREATE TABLE serviceable_pincodes (
  pincode          text PRIMARY KEY,
  pickup_available boolean NOT NULL
);

CREATE TABLE app_settings (
  key        text PRIMARY KEY,
  value      text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────── Orders ─────────────
CREATE TABLE orders (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_no            text NOT NULL UNIQUE,
  customer_id         uuid NOT NULL REFERENCES users(id),
  status              text NOT NULL CHECK (status IN ('PLACED','CONFIRMED','PARTIALLY_SHIPPED','SHIPPED',
                        'PARTIALLY_DELIVERED','DELIVERED','PARTIALLY_CANCELLED','CANCELLED')),
  currency            text NOT NULL DEFAULT 'INR',
  subtotal            numeric(18,2) NOT NULL CHECK (subtotal >= 0),
  discount_total      numeric(18,2) NOT NULL DEFAULT 0 CHECK (discount_total >= 0),
  tax_total           numeric(18,2) NOT NULL DEFAULT 0 CHECK (tax_total >= 0),
  shipping_total      numeric(18,2) NOT NULL DEFAULT 0 CHECK (shipping_total >= 0),
  grand_total         numeric(18,2) NOT NULL CHECK (grand_total >= 0),
  shipping_address_id uuid NOT NULL REFERENCES addresses(id),
  placed_at           timestamptz NOT NULL,
  version             int NOT NULL DEFAULT 1,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (grand_total = subtotal - discount_total + tax_total + shipping_total)
);
CREATE INDEX orders_customer_idx ON orders(customer_id, placed_at DESC);
CREATE TRIGGER orders_updated BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE order_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id        uuid NOT NULL REFERENCES orders(id),
  line_no         int NOT NULL,
  sku             text NOT NULL,
  product_name    text NOT NULL,
  category_code   text NOT NULL,
  is_returnable   boolean NOT NULL DEFAULT true,
  unit_price      numeric(18,2) NOT NULL CHECK (unit_price >= 0),
  quantity        int NOT NULL CHECK (quantity > 0),
  discount_amount numeric(18,2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  tax_amount      numeric(18,2) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  line_total      numeric(18,2) NOT NULL,
  UNIQUE (order_id, line_no),
  CHECK (line_total = unit_price * quantity - discount_amount + tax_amount),
  CHECK (line_total >= 0)
);
CREATE INDEX order_items_order_idx ON order_items(order_id);

-- Quantity ledger: the database refuses any over-cancel, over-ship or over-return.
CREATE TABLE order_item_ledger (
  order_item_id     uuid PRIMARY KEY REFERENCES order_items(id),
  ordered_qty       int NOT NULL CHECK (ordered_qty > 0),
  shipped_qty       int NOT NULL DEFAULT 0 CHECK (shipped_qty >= 0),
  delivered_qty     int NOT NULL DEFAULT 0 CHECK (delivered_qty >= 0),
  cancelled_qty     int NOT NULL DEFAULT 0 CHECK (cancelled_qty >= 0),
  active_return_qty int NOT NULL DEFAULT 0 CHECK (active_return_qty >= 0),
  returned_qty      int NOT NULL DEFAULT 0 CHECK (returned_qty >= 0),
  -- units already allocated to a refund (cancelled or returned and refunded); used for rounding remainder
  refunded_units    int NOT NULL DEFAULT 0 CHECK (refunded_units >= 0),
  CHECK (cancelled_qty + shipped_qty <= ordered_qty),
  CHECK (delivered_qty <= shipped_qty),
  CHECK (active_return_qty + returned_qty <= delivered_qty),
  CHECK (refunded_units <= ordered_qty)
);

CREATE TABLE order_payments (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id            uuid NOT NULL REFERENCES orders(id),
  method              text NOT NULL CHECK (method IN ('CARD','UPI','NETBANKING','WALLET','COD')),
  provider            text NOT NULL CHECK (provider IN ('RAZORPAY','FAKE','COD')),
  provider_payment_id text UNIQUE,
  provider_order_id   text,
  status              text NOT NULL CHECK (status IN ('PENDING','CAPTURED','FAILED')),
  captured_amount     numeric(18,2) NOT NULL DEFAULT 0 CHECK (captured_amount >= 0),
  -- includes amounts reserved by refunds still in flight
  refunded_amount     numeric(18,2) NOT NULL DEFAULT 0 CHECK (refunded_amount >= 0),
  captured_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (refunded_amount <= captured_amount)
);
CREATE INDEX order_payments_order_idx ON order_payments(order_id);

CREATE TABLE order_status_history (
  id          bigserial PRIMARY KEY,
  order_id    uuid NOT NULL REFERENCES orders(id),
  from_status text,
  to_status   text NOT NULL,
  actor_id    uuid,
  note        text,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_status_history_idx ON order_status_history(order_id, at);

CREATE TABLE cancellations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cancellation_no text NOT NULL UNIQUE,
  order_id        uuid NOT NULL REFERENCES orders(id),
  requested_by    uuid NOT NULL REFERENCES users(id),
  reason          text NOT NULL,
  refund_amount   numeric(18,2) NOT NULL CHECK (refund_amount >= 0),
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE cancellation_items (
  cancellation_id uuid NOT NULL REFERENCES cancellations(id),
  order_item_id   uuid NOT NULL REFERENCES order_items(id),
  quantity        int NOT NULL CHECK (quantity > 0),
  refund_amount   numeric(18,2) NOT NULL CHECK (refund_amount >= 0),
  PRIMARY KEY (cancellation_id, order_item_id)
);

-- ───────────── Shipments & tracking ─────────────
CREATE TABLE shipments (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id             uuid NOT NULL REFERENCES orders(id),
  direction            text NOT NULL CHECK (direction IN ('OUTBOUND','RETURN')),
  return_id            uuid,
  carrier              text NOT NULL,
  awb                  text UNIQUE,
  provider_shipment_id text,
  status               text NOT NULL,
  status_rank          int NOT NULL DEFAULT 10,
  exception_status     text,
  eta                  timestamptz,
  delivered_at         timestamptz,
  last_event_at        timestamptz,
  version              int NOT NULL DEFAULT 1,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX shipments_order_idx ON shipments(order_id);
CREATE TRIGGER shipments_updated BEFORE UPDATE ON shipments FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE shipment_items (
  shipment_id   uuid NOT NULL REFERENCES shipments(id),
  order_item_id uuid NOT NULL REFERENCES order_items(id),
  quantity      int NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (shipment_id, order_item_id)
);

CREATE TABLE tracking_events (
  id              bigserial PRIMARY KEY,
  shipment_id     uuid NOT NULL REFERENCES shipments(id),
  dedupe_key      text NOT NULL UNIQUE,
  provider_status text NOT NULL,
  status          text NOT NULL,
  description     text,
  location        text,
  event_at        timestamptz NOT NULL,
  received_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tracking_events_shipment_idx ON tracking_events(shipment_id, event_at);

-- ───────────── Return policy ─────────────
CREATE TABLE return_policies (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version                   int NOT NULL UNIQUE,
  window_days               int NOT NULL CHECK (window_days > 0),
  day_type                  text NOT NULL DEFAULT 'CALENDAR' CHECK (day_type IN ('CALENDAR','BUSINESS')),
  cutoff_inclusive          boolean NOT NULL DEFAULT true,
  timezone                  text NOT NULL DEFAULT 'Asia/Kolkata',
  auto_approve_max_amount   numeric(18,2) NOT NULL,
  manual_review_reasons     text[] NOT NULL DEFAULT '{}',
  non_returnable_categories text[] NOT NULL DEFAULT '{}',
  max_pickup_attempts       int NOT NULL DEFAULT 3,
  is_active                 boolean NOT NULL DEFAULT false,
  published_at              timestamptz NOT NULL DEFAULT now()
);
-- Only one active policy at a time.
CREATE UNIQUE INDEX return_policies_one_active ON return_policies(is_active) WHERE is_active;

CREATE TABLE return_reasons (
  code              text PRIMARY KEY,
  label             text NOT NULL,
  evidence_required boolean NOT NULL DEFAULT false,
  is_active         boolean NOT NULL DEFAULT true,
  sort_order        int NOT NULL DEFAULT 0
);

-- ───────────── Returns ─────────────
CREATE TABLE returns (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  return_no          text NOT NULL UNIQUE,
  order_id           uuid NOT NULL REFERENCES orders(id),
  customer_id        uuid NOT NULL REFERENCES users(id),
  policy_id          uuid NOT NULL REFERENCES return_policies(id),
  status             text NOT NULL CHECK (status IN ('REQUESTED','PENDING_REVIEW','APPROVED','REJECTED',
                       'PICKUP_SCHEDULED','PICKUP_FAILED','PICKED_UP','RECEIVED','INSPECTED','REFUND_PENDING',
                       'COMPLETED','SENT_BACK','CANCELLED')),
  method             text NOT NULL CHECK (method IN ('PICKUP','SELF_SHIP')),
  pickup_address_id  uuid REFERENCES addresses(id),
  estimated_refund   numeric(18,2) NOT NULL CHECK (estimated_refund >= 0),
  decision_note      text,
  rejection_reason   text,
  cancel_reason      text,
  decided_by         uuid REFERENCES users(id),
  decided_at         timestamptz,
  requested_at       timestamptz NOT NULL DEFAULT now(),
  closed_at          timestamptz,
  version            int NOT NULL DEFAULT 1,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (method = 'SELF_SHIP' OR pickup_address_id IS NOT NULL)
);
CREATE INDEX returns_customer_idx ON returns(customer_id, requested_at DESC);
CREATE INDEX returns_status_idx ON returns(status, requested_at);
CREATE INDEX returns_order_idx ON returns(order_id);
CREATE TRIGGER returns_updated BEFORE UPDATE ON returns FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE return_items (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  return_id          uuid NOT NULL REFERENCES returns(id),
  order_item_id      uuid NOT NULL REFERENCES order_items(id),
  quantity_requested int NOT NULL CHECK (quantity_requested > 0),
  quantity_approved  int CHECK (quantity_approved >= 0 AND quantity_approved <= quantity_requested),
  quantity_received  int CHECK (quantity_received >= 0),
  reason_code        text NOT NULL REFERENCES return_reasons(code),
  comment            text CHECK (char_length(comment) <= 500),
  inspection_result  text CHECK (inspection_result IN ('PASS','FAIL')),
  refund_amount      numeric(18,2) CHECK (refund_amount >= 0),
  UNIQUE (return_id, order_item_id),
  CHECK (quantity_received IS NULL OR quantity_approved IS NULL OR quantity_received <= quantity_approved)
);

CREATE TABLE uploads (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id      uuid NOT NULL REFERENCES users(id),
  file_key      text NOT NULL UNIQUE,
  original_name text NOT NULL,
  mime_type     text NOT NULL CHECK (mime_type IN ('image/jpeg','image/png','image/webp')),
  size_bytes    int NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5242880),
  sha256        text NOT NULL,
  return_item_id uuid REFERENCES return_items(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE return_status_history (
  id          bigserial PRIMARY KEY,
  return_id   uuid NOT NULL REFERENCES returns(id),
  from_status text,
  to_status   text NOT NULL,
  actor_id    uuid,
  actor_type  text NOT NULL CHECK (actor_type IN ('CUSTOMER','STAFF','SYSTEM','COURIER','PROVIDER')),
  note        text,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX return_status_history_idx ON return_status_history(return_id, at);

CREATE TABLE pickups (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  return_id      uuid NOT NULL REFERENCES returns(id),
  provider       text NOT NULL,
  provider_ref   text,
  shipment_id    uuid REFERENCES shipments(id),
  status         text NOT NULL CHECK (status IN ('REQUESTED','SCHEDULED','PICKED_UP','FAILED','CANCELLED')),
  attempt_count  int NOT NULL DEFAULT 0,
  scheduled_for  date,
  last_error     text,
  version        int NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
-- At most one live pickup per return.
CREATE UNIQUE INDEX pickups_one_live ON pickups(return_id) WHERE status IN ('REQUESTED','SCHEDULED');
CREATE TRIGGER pickups_updated BEFORE UPDATE ON pickups FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE receipts (
  return_item_id    uuid PRIMARY KEY REFERENCES return_items(id),
  quantity_received int NOT NULL CHECK (quantity_received >= 0),
  note              text,
  received_by       uuid NOT NULL REFERENCES users(id),
  received_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE inspections (
  return_item_id uuid PRIMARY KEY REFERENCES return_items(id),
  result         text NOT NULL CHECK (result IN ('PASS','FAIL')),
  condition_code text NOT NULL CHECK (condition_code IN ('NEW','GOOD','DAMAGED','USED','WRONG_ITEM','MISSING_PARTS')),
  notes          text,
  inspector_id   uuid NOT NULL REFERENCES users(id),
  inspected_at   timestamptz NOT NULL DEFAULT now()
);

-- ───────────── Refunds ─────────────
CREATE TABLE refunds (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  refund_no        text NOT NULL UNIQUE,
  order_id         uuid NOT NULL REFERENCES orders(id),
  source_type      text NOT NULL CHECK (source_type IN ('RETURN','CANCELLATION')),
  return_id        uuid REFERENCES returns(id),
  cancellation_id  uuid REFERENCES cancellations(id),
  amount           numeric(18,2) NOT NULL CHECK (amount > 0),
  currency         text NOT NULL DEFAULT 'INR',
  status           text NOT NULL CHECK (status IN ('PENDING','PROCESSING','SUCCESSFUL','FAILED','UNKNOWN','PENDING_MANUAL')),
  failure_reason   text,
  manual_reference text,
  initiated_by     uuid REFERENCES users(id),
  confirmed_at     timestamptz,
  version          int NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK ((source_type = 'RETURN' AND return_id IS NOT NULL AND cancellation_id IS NULL)
      OR (source_type = 'CANCELLATION' AND cancellation_id IS NOT NULL AND return_id IS NULL))
);
-- One refund per return and per cancellation.
CREATE UNIQUE INDEX refunds_one_per_return ON refunds(return_id) WHERE return_id IS NOT NULL;
CREATE UNIQUE INDEX refunds_one_per_cancellation ON refunds(cancellation_id) WHERE cancellation_id IS NOT NULL;
CREATE INDEX refunds_status_idx ON refunds(status, created_at);
CREATE TRIGGER refunds_updated BEFORE UPDATE ON refunds FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE refund_attempts (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  refund_id          uuid NOT NULL REFERENCES refunds(id),
  order_payment_id   uuid NOT NULL REFERENCES order_payments(id),
  attempt_no         int NOT NULL CHECK (attempt_no > 0),
  amount             numeric(18,2) NOT NULL CHECK (amount > 0),
  idempotency_key    text NOT NULL UNIQUE,
  provider_refund_id text UNIQUE,
  status             text NOT NULL CHECK (status IN ('PENDING','PROCESSING','SUCCESSFUL','FAILED','UNKNOWN','PENDING_MANUAL')),
  error              text,
  last_response      jsonb,
  sent_at            timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (refund_id, order_payment_id, attempt_no)
);
CREATE TRIGGER refund_attempts_updated BEFORE UPDATE ON refund_attempts FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Fake payment provider's own records (stands in for Razorpay until keys arrive).
CREATE TABLE fake_provider_refunds (
  provider_refund_id text PRIMARY KEY,
  payment_id         text NOT NULL,
  idempotency_key    text NOT NULL UNIQUE,
  amount_paise       bigint NOT NULL,
  status             text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now()
);

-- ───────────── Platform ─────────────
CREATE TABLE idempotency_keys (
  user_id         uuid NOT NULL,
  route           text NOT NULL,
  key             text NOT NULL,
  request_hash    text NOT NULL,
  status          text NOT NULL CHECK (status IN ('IN_PROGRESS','COMPLETED')),
  response_status int,
  response_body   jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, route, key)
);

CREATE TABLE webhook_events (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider          text NOT NULL,
  external_event_id text NOT NULL,
  event_type        text,
  payload           jsonb NOT NULL,
  status            text NOT NULL DEFAULT 'RECEIVED' CHECK (status IN ('RECEIVED','PROCESSED','IGNORED','FAILED')),
  error             text,
  received_at       timestamptz NOT NULL DEFAULT now(),
  processed_at      timestamptz,
  UNIQUE (provider, external_event_id)
);

CREATE TABLE outbox_events (
  id             bigserial PRIMARY KEY,
  event_type     text NOT NULL,
  aggregate_type text NOT NULL,
  aggregate_id   text NOT NULL,
  payload        jsonb NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  published_at   timestamptz,
  attempts       int NOT NULL DEFAULT 0,
  last_error     text
);
CREATE INDEX outbox_unpublished_idx ON outbox_events(id) WHERE published_at IS NULL;

CREATE TABLE audit_logs (
  id             bigserial PRIMARY KEY,
  actor_id       uuid,
  actor_role     text NOT NULL,
  action         text NOT NULL,
  entity_type    text NOT NULL,
  entity_id      text NOT NULL,
  before         jsonb,
  after          jsonb,
  reason         text,
  correlation_id text,
  occurred_at    timestamptz NOT NULL DEFAULT now(),
  prev_hash      text,
  hash           text NOT NULL
);
CREATE INDEX audit_entity_idx ON audit_logs(entity_type, entity_id, occurred_at);

CREATE TABLE notifications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dedupe_key  text NOT NULL UNIQUE,
  user_id     uuid REFERENCES users(id),
  channel     text NOT NULL DEFAULT 'EMAIL',
  template    text NOT NULL,
  to_address  text NOT NULL,
  subject     text NOT NULL,
  status      text NOT NULL CHECK (status IN ('PENDING','SENT','FAILED')),
  error       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  sent_at     timestamptz
);

-- Human-readable numbers (RMA-…, REF-…, CAN-…).
CREATE SEQUENCE return_no_seq START 100001;
CREATE SEQUENCE refund_no_seq START 500001;
CREATE SEQUENCE cancellation_no_seq START 700001;
