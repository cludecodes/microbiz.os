-- Free plan is CRM-only by owner decision: WhatsApp CRM keeps its allowance,
-- every other app has a zero (deny-by-default) allowance so the launcher shows
-- "Requires plan upgrade". The hidden admin-unlimited plan is unaffected.

UPDATE plans SET limits = json_set(
  limits,
  '$."qr-menu.scans"', 0,
  '$."invoices.monthly"', 0,
  '$."appointments.monthly"', 0,
  '$."cv-generator.monthly"', 0,
  '$."pdf-tools.monthly"', 0,
  '$."referrals.general"', 0,
  '$."digital-downloads.monthly"', 0,
  '$."lead-marketplace.monthly"', 0
) WHERE id = 'free';
