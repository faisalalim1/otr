-- Baseline: helpers shared by every later migration.
-- Business tables (orders, shipments, returns, refunds, ledgers, audit, outbox)
-- arrive in 0002_core_schema.sql with backlog item BL-01.
-- All timestamps are timestamptz; connections run with timezone=UTC (see src/db/db.ts).

-- Keeps updated_at honest on every aggregate table.
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
