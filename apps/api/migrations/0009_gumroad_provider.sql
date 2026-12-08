-- Gumroad provider (ported from sehatset): SQLite/D1 cannot ALTER a CHECK, so
-- `payments` is rebuilt with the extended provider allowlist. D1 rewrites
-- child-table FK references when the parent is renamed (legacy_alter_table is
-- ignored), so every child table is rebuilt too, pointing at the NEW payments
-- table, BEFORE the old one is dropped. All rows are preserved.

-- 1. Rebuild payments with gumroad in the allowlist.
ALTER TABLE payments RENAME TO payments_old;

CREATE TABLE payments (
  id                 TEXT PRIMARY KEY,
  workspace_id       TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  invoice_id         TEXT REFERENCES invoices(id),
  order_id           TEXT REFERENCES orders(id),
  provider           TEXT NOT NULL CHECK (provider IN ('safepay','lemonsqueezy','gumroad','bank','raast','payoneer','manual')),
  provider_txn_ref   TEXT,
  amount_minor       INTEGER NOT NULL,
  fee_minor          INTEGER NOT NULL DEFAULT 0,
  currency           TEXT NOT NULL CHECK (currency IN ('PKR','USD')),
  status             TEXT NOT NULL CHECK (status IN ('initiated','awaiting_confirmation','confirmed','failed','refunded','canceled')),
  settlement_status  TEXT NOT NULL DEFAULT 'not_applicable' CHECK (settlement_status IN ('not_applicable','pending','settled','mismatch')),
  refund_minor       INTEGER NOT NULL DEFAULT 0,
  idempotency_key    TEXT UNIQUE,
  created_at         TEXT NOT NULL,
  confirmed_at       TEXT,
  settled_at         TEXT,
  plan_id            TEXT REFERENCES plans(id),
  purchase_id        TEXT,
  lead_purchase_id   TEXT,
  CHECK (confirmed_at IS NULL OR status IN ('confirmed','refunded'))
);

INSERT INTO payments
  (id, workspace_id, invoice_id, order_id, provider, provider_txn_ref, amount_minor, fee_minor,
   currency, status, settlement_status, refund_minor, idempotency_key, created_at, confirmed_at,
   settled_at, plan_id, purchase_id, lead_purchase_id)
SELECT id, workspace_id, invoice_id, order_id, provider, provider_txn_ref, amount_minor, fee_minor,
       currency, status, settlement_status, refund_minor, idempotency_key, created_at, confirmed_at,
       settled_at, plan_id, purchase_id, lead_purchase_id
  FROM payments_old;

-- 2. Rebuild each child table so its FK points at the NEW payments table.

ALTER TABLE payment_events RENAME TO payment_events_old;
CREATE TABLE payment_events (
  id                  TEXT PRIMARY KEY,
  provider            TEXT NOT NULL,
  event_id            TEXT NOT NULL,
  payment_id          TEXT REFERENCES payments(id),
  event_type          TEXT NOT NULL,
  signature_verified  INTEGER NOT NULL DEFAULT 0 CHECK (signature_verified IN (0,1)),
  payload             TEXT NOT NULL,
  processed_at        TEXT NOT NULL,
  UNIQUE (provider, event_id)
);
INSERT INTO payment_events
  (id, provider, event_id, payment_id, event_type, signature_verified, payload, processed_at)
SELECT id, provider, event_id, payment_id, event_type, signature_verified, payload, processed_at
  FROM payment_events_old;
DROP TABLE payment_events_old;
CREATE INDEX idx_payment_events_payment ON payment_events(payment_id);

ALTER TABLE bank_settlements RENAME TO bank_settlements_old;
CREATE TABLE bank_settlements (
  id              TEXT PRIMARY KEY,
  workspace_id    TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  payment_id      TEXT REFERENCES payments(id),
  provider        TEXT NOT NULL CHECK (provider IN ('bank','raast')),
  reference       TEXT NOT NULL,
  expected_minor  INTEGER NOT NULL,
  received_minor  INTEGER NOT NULL DEFAULT 0,
  currency        TEXT NOT NULL CHECK (currency IN ('PKR','USD')),
  status          TEXT NOT NULL CHECK (status IN ('pending','partial','settled','mismatch')),
  settled_at      TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
INSERT INTO bank_settlements
  (id, workspace_id, payment_id, provider, reference, expected_minor, received_minor, currency, status, settled_at, created_at, updated_at)
SELECT id, workspace_id, payment_id, provider, reference, expected_minor, received_minor, currency, status, settled_at, created_at, updated_at
  FROM bank_settlements_old;
DROP TABLE bank_settlements_old;
CREATE INDEX idx_bank_settlements_workspace ON bank_settlements(workspace_id, status);

ALTER TABLE digital_purchases RENAME TO digital_purchases_old;
CREATE TABLE digital_purchases (
  id             TEXT PRIMARY KEY,
  workspace_id   TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  product_id     TEXT NOT NULL REFERENCES digital_products(id),
  buyer_email    TEXT NOT NULL,
  payment_id     TEXT REFERENCES payments(id),
  status         TEXT NOT NULL DEFAULT 'awaiting_payment'
                 CHECK (status IN ('awaiting_payment','delivered','canceled')),
  delivery_token TEXT NOT NULL UNIQUE,
  created_at     TEXT NOT NULL,
  paid_at        TEXT,
  delivered_at   TEXT
);
INSERT INTO digital_purchases
  (id, workspace_id, product_id, buyer_email, payment_id, status, delivery_token, created_at, paid_at, delivered_at)
SELECT id, workspace_id, product_id, buyer_email, payment_id, status, delivery_token, created_at, paid_at, delivered_at
  FROM digital_purchases_old;
DROP TABLE digital_purchases_old;
CREATE INDEX idx_digital_purchases_ws ON digital_purchases(workspace_id, status);
CREATE INDEX idx_digital_purchases_product ON digital_purchases(product_id);

ALTER TABLE lead_purchases RENAME TO lead_purchases_old;
CREATE TABLE lead_purchases (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  listing_id   TEXT NOT NULL REFERENCES lead_listings(id),
  payment_id   TEXT REFERENCES payments(id),
  status       TEXT NOT NULL DEFAULT 'awaiting_payment'
               CHECK (status IN ('awaiting_payment','delivered','canceled')),
  created_at   TEXT NOT NULL,
  paid_at      TEXT,
  delivered_at TEXT
);
INSERT INTO lead_purchases
  (id, workspace_id, listing_id, payment_id, status, created_at, paid_at, delivered_at)
SELECT id, workspace_id, listing_id, payment_id, status, created_at, paid_at, delivered_at
  FROM lead_purchases_old;
DROP TABLE lead_purchases_old;
CREATE INDEX idx_lead_purchases_ws ON lead_purchases(workspace_id, status);

-- 3. No child references remain — the old payments table can go.
DROP TABLE payments_old;

CREATE INDEX idx_payments_workspace ON payments(workspace_id, created_at DESC);
CREATE UNIQUE INDEX idx_payments_provider_ref ON payments(provider, provider_txn_ref) WHERE provider_txn_ref IS NOT NULL;
CREATE INDEX idx_payments_provider_status ON payments(provider, status);
CREATE INDEX idx_payments_settlement ON payments(settlement_status, provider);
CREATE INDEX idx_payments_purchase ON payments(purchase_id) WHERE purchase_id IS NOT NULL;
CREATE INDEX idx_payments_lead_purchase ON payments(lead_purchase_id) WHERE lead_purchase_id IS NOT NULL;
