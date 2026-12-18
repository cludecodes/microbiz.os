-- Internal plan for the owner's super-admin workspaces: every app's feature
-- key exists (deny-by-default) with an unlimited allowance. Hidden from the
-- public catalog (is_public = 0) and price 0 — no payment/revenue is implied.
-- Assignment to specific workspaces is a one-time admin data operation, not
-- part of the migration (no hardcoded user/workspace ids in schema history).

INSERT INTO plans (id, name, price_minor, currency, limits, features, is_active, is_public, sort)
VALUES (
  'admin-unlimited',
  'Super Admin (Internal)',
  0,
  'PKR',
  '{"whatsapp-crm.orders":null,"qr-menu.scans":null,"invoices.monthly":null,"team_members":null,"appointments.monthly":null,"cv-generator.monthly":null,"pdf-tools.monthly":null,"referrals.general":null,"digital-downloads.monthly":null,"lead-marketplace.monthly":null}',
  '["urdu_locale","api_access"]',
  1,
  0,
  99
)
ON CONFLICT DO NOTHING;
