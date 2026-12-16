-- Staff tools and platform hardening.

-- Internal notes on a return. Staff only: never returned by customer routes.
CREATE TABLE return_notes (
  id         bigserial PRIMARY KEY,
  return_id  uuid NOT NULL REFERENCES returns(id),
  author_id  uuid NOT NULL REFERENCES users(id),
  body       text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX return_notes_return_idx ON return_notes(return_id, created_at);

-- Shared rate-limit counters (sign-in failures, public tracking lookups). Kept in the
-- database so limits survive a restart and hold across several API instances.
CREATE TABLE rate_limits (
  key        text PRIMARY KEY CHECK (char_length(key) <= 200),
  count      int NOT NULL CHECK (count > 0),
  expires_at timestamptz NOT NULL
);
CREATE INDEX rate_limits_expires_idx ON rate_limits(expires_at);

-- The staff queues filter and sort on the time a return last moved.
CREATE INDEX returns_status_updated_idx ON returns(status, updated_at);
