-- Storefront: a product catalogue and order numbers, so orders are placed through the app
-- (sign-up → cart → checkout → payment) instead of only being loaded as fixtures.

CREATE TABLE products (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sku           text NOT NULL UNIQUE CHECK (sku ~ '^[A-Z0-9-]{3,30}$'),
  name          text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  description   text CHECK (char_length(description) <= 500),
  category_code text NOT NULL,
  price         numeric(18,2) NOT NULL CHECK (price > 0),
  is_returnable boolean NOT NULL DEFAULT true,
  is_active     boolean NOT NULL DEFAULT true,
  -- The database refuses to sell more than is in stock, whatever the code does.
  stock         int NOT NULL DEFAULT 0 CHECK (stock >= 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER products_updated BEFORE UPDATE ON products FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Orders placed through checkout are numbered from here (fixtures use ORD-1xxxx / ORD-2xxxx).
CREATE SEQUENCE order_no_seq START 30001;
