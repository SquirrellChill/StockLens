-- StockLens schema (Postgres). Safe to run more than once.
-- The API creates these automatically on startup; this file is the same SQL for reference.

CREATE TABLE IF NOT EXISTS users (
  id            text PRIMARY KEY,
  name          text NOT NULL,
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  token_version integer NOT NULL DEFAULT 0,
  avatar        text,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS resets (
  id         bigserial PRIMARY KEY,
  user_id    text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash  text NOT NULL,
  attempts   integer NOT NULL DEFAULT 0,
  expires_at double precision NOT NULL
);

CREATE TABLE IF NOT EXISTS products (
  id                text PRIMARY KEY,
  user_id           text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name              text NOT NULL,
  quantity          integer NOT NULL CHECK (quantity >= 0),
  unit_price        numeric(14,4) NOT NULL CHECK (unit_price >= 0),
  expiration_date   date,
  alternative_names jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at        timestamptz NOT NULL DEFAULT now(),
  seq               bigserial
);
CREATE INDEX IF NOT EXISTS idx_products_user ON products(user_id, created_at DESC, seq DESC);

CREATE TABLE IF NOT EXISTS sales (
  id      text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date    timestamptz NOT NULL DEFAULT now(),
  total   numeric(14,2) NOT NULL,
  seq     bigserial
);
CREATE INDEX IF NOT EXISTS idx_sales_user ON sales(user_id, date DESC);

CREATE TABLE IF NOT EXISTS sale_items (
  id         bigserial PRIMARY KEY,
  sale_id    text NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  product_id text,                       -- no FK: history survives deleting a product
  name       text NOT NULL,
  quantity   integer NOT NULL,
  unit_price numeric(14,4) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sale_items_sale ON sale_items(sale_id);

CREATE TABLE IF NOT EXISTS invoices (
  id             text PRIMARY KEY,
  user_id        text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date           timestamptz NOT NULL DEFAULT now(),
  supplier       text NOT NULL,
  invoice_number text NOT NULL,
  total          numeric(14,2) NOT NULL,
  client_ref     text,                   -- idempotency key: a retried "confirm" never adds stock twice
  seq            bigserial
);
CREATE INDEX IF NOT EXISTS idx_invoices_user ON invoices(user_id, date DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_invoices_client_ref ON invoices(user_id, client_ref) WHERE client_ref IS NOT NULL;

CREATE TABLE IF NOT EXISTS invoice_items (
  id         bigserial PRIMARY KEY,
  invoice_id text NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  name       text NOT NULL,
  quantity   integer NOT NULL,
  unit_price numeric(14,4) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice ON invoice_items(invoice_id);

-- Each invoice line points at the product it created or added stock to.
-- (ALTER, because invoice_items already exists on databases created before this column.)
-- SET NULL: deleting a product keeps the invoice history, like sale_items.
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS product_id text REFERENCES products(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_invoice_items_product ON invoice_items(product_id);

-- Optional product photo: a small square JPEG stored as a data: URL (same approach as users.avatar).
ALTER TABLE products ADD COLUMN IF NOT EXISTS image text;

-- ======================= Expiration alerts and stock batches =======================
-- Per-product warning window. NULL = use the system default (EXPIRATION_ALERT_DEFAULT_DAYS).
ALTER TABLE products ADD COLUMN IF NOT EXISTS expiration_alert_days integer
  CHECK (expiration_alert_days IS NULL OR expiration_alert_days BETWEEN 0 AND 3650);

-- Every delivery of a product is its own batch with its own expiry date.
-- products.quantity is always the sum of its batches' quantity_remaining (the API keeps it in step).
-- products.expiration_date is no longer used; expiry lives on the batch.
CREATE TABLE IF NOT EXISTS stock_batches (
  id                 text PRIMARY KEY,
  user_id            text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id         text NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  batch_code         text,
  quantity_received  integer NOT NULL CHECK (quantity_received >= 0),
  quantity_remaining integer NOT NULL CHECK (quantity_remaining >= 0),
  unit_cost          numeric(14,4),
  expiration_date    date,                              -- NULL = no expiration date recorded
  received_at        timestamptz NOT NULL DEFAULT now(),
  source             text NOT NULL DEFAULT 'manual',    -- manual | invoice | migration
  invoice_id         text REFERENCES invoices(id) ON DELETE SET NULL,
  notes              text,
  seq                bigserial
);
CREATE INDEX IF NOT EXISTS idx_batches_user ON stock_batches(user_id, expiration_date);
CREATE INDEX IF NOT EXISTS idx_batches_product_fefo ON stock_batches(product_id, expiration_date NULLS LAST, received_at, seq)
  WHERE quantity_remaining > 0;

-- Which batches a sold line was taken from (FEFO). No FK to the batch: history survives a write-off.
CREATE TABLE IF NOT EXISTS sale_item_batches (
  id              bigserial PRIMARY KEY,
  sale_item_id    bigint NOT NULL REFERENCES sale_items(id) ON DELETE CASCADE,
  batch_id        text,
  batch_code      text,
  expiration_date date,
  quantity        integer NOT NULL CHECK (quantity > 0)
);
CREATE INDEX IF NOT EXISTS idx_sale_item_batches_item ON sale_item_batches(sale_item_id);

-- One-time upgrade of existing data: stock that predates batches becomes one batch per product,
-- keeping the product's old expiration date. Safe to run again (only products with no batch are touched).
SELECT pg_advisory_xact_lock(727401);
INSERT INTO stock_batches (id, user_id, product_id, batch_code, quantity_received, quantity_remaining, expiration_date, source)
SELECT gen_random_uuid()::text, p.user_id, p.id, 'EXISTING', p.quantity, p.quantity, p.expiration_date, 'migration'
FROM products p
WHERE p.quantity > 0 AND NOT EXISTS (SELECT 1 FROM stock_batches b WHERE b.product_id = p.id);
