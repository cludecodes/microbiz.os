# Production checklist (M8)

Run every line against the live project after any deploy. Fail closed: if a
secret is missing, the affected provider stays disabled (501/401) rather than
faking a payment.

## 1. Code + database

```bash
git push origin master:main             # Vercel SPA auto-deploys from main
cd apps/api
npx wrangler d1 migrations apply microbiz --remote
npx wrangler deploy
```

Migrations are additive and idempotent. `0009_gumroad_provider.sql` rebuilds
`payments` + four child tables to extend the provider allowlist — it copies all
rows; verify counts before/after if you are doing this on a live database.

## 2. Worker secrets / vars

```bash
npx wrangler secret put PAYOUT_ENCRYPTION_KEY
npx wrangler secret put GUMROAD_SELLER_ID             # Gumroad Ping auth
npx wrangler secret put RAAST_PAY_TO                  # Raast wallet
npx wrangler secret put RAAST_IBAN                    # Raast IBAN
```

Owner-configured URLs (Worker vars or secrets): `GUMROAD_PRODUCT_URL`,
`GUMROAD_DIGITAL_PRODUCT_URL`, `GUMROAD_LEAD_PRODUCT_URL` (PKR products).

Web app (Vercel project env): `VITE_GUMROAD_PRODUCT_URL`,
`VITE_GUMROAD_DIGITAL_PRODUCT_URL`, `VITE_GUMROAD_LEAD_PRODUCT_URL` — public
permalinks only, never a seller token or webhook secret.

## 3. Gumroad Dashboard

Live configuration (reusing sehatset's account, per owner instruction):

| Setting | Value |
| ------- | ----- |
| Seller id (Worker secret `GUMROAD_SELLER_ID`) | `7367341324343` |
| Plan permalink (`GUMROAD_PRODUCT_URL`, `VITE_GUMROAD_PRODUCT_URL`) | `https://shophippy.gumroad.com/l/microbiz-plan` |
| Digital permalink (`GUMROAD_DIGITAL_PRODUCT_URL`, `VITE_…`) | `https://shophippy.gumroad.com/l/microbiz-digital` |
| Lead permalink (`GUMROAD_LEAD_PRODUCT_URL`, `VITE_…`) | `https://shophippy.gumroad.com/l/microbiz-lead` |
| Raast pay-to (`RAAST_PAY_TO`, Worker secret) | `03044732782` — Raast only; Payoneer stays generic |
| Raast IBAN (`RAAST_IBAN`, Worker secret) | `PK48JCMA2209923044732782` — Raast only |

Verified live without faking revenue: provider shows `configured: true`, a bad
seller Ping returns 401, and checkout builds
`https://shophippy.gumroad.com/l/microbiz-plan?price=1500.00&wanted=true&payment_id=MB-…`.
The three `microbiz-*` products are Pay-What-You-Want (created via the WSL
Gumroad CLI authenticated as Shophippy Digital, `sendrecivepkr@gmail.com`), and
the sale Ping is registered to
`https://microbiz-api.microbiz-os-cludecodes.workers.dev/api/webhooks/gumroad`
without removing the existing SehatSet webhook.
**A valid Ping was never sent to production in testing** — that would post a
fake receipt to the ledger. Only a real Gumroad purchase should produce one.

Manual step still required in the Gumroad Dashboard:
   leads (or one product with `price` overrides).
2. Set the Ping URL to `https://microbiz-api.microbiz-os-cludecodes.workers.dev/api/webhooks/gumroad`
   (also reachable through the SPA proxy at `https://microbizos.vercel.app/api/webhooks/gumroad`).
3. Confirm the Dashboard seller id matches `GUMROAD_SELLER_ID`; a mismatch is
   audited and rejected with 401.

## 4. Preflight + regression

```bash
BASE_URL=https://microbizos.vercel.app node scripts/preflight.mjs
npm run test -w @microbiz/api        # 24 unit tests + 12 integration suites
npm run typecheck -w @microbiz/shared
npm run typecheck -w @microbiz/api
npm run typecheck -w @microbiz/web
```

Security invariants from `test/security.mjs`: secure headers, CSRF on all
mutations, auth + membership isolation, super-admin gates, webhook fail-closed,
deny-by-default plan keys, injection handling, no secrets in audit rows.

## 5. Password recovery + super admin

Password recovery is admin-issued (no email provider): member requests at
`/forgot-password`, super admin issues a one-time code in the Admin page, member
redeems at `/reset-password` (15-minute expiry, single use, hash-only storage).
The live super admin password was reset via D1 and delivered to the owner
out-of-band — **never commit credentials to this repo**.

## 6. Manual live smoke (browser)

- Register → first Free workspace → App launcher shows all nine apps;
  `digital-downloads`/`lead-marketplace` are enabled with plan keys.
- Referral: create a code → register a second user with `?ref=CODE` →
  referrer's `/api/referrals/me` shows a conversion.
- Digital: create a product, record a bank purchase → delivery locked (403) →
  admin confirms receipt → token-gated `/d/:workspaceId/:purchaseId?token=`
  page shows the Download button; referrer gets a pending 10% commission.
- Leads: list a qualified+consented lead → buyer purchase → contact details
  hidden until confirm → after confirm the lead exists in the buyer's workspace.
- Gumroad: checkout link carries `price`/`wanted=true`/`payment_id`; a Ping
  with a bad seller gets 401; a valid Ping confirms once (replay is idempotent).

## 7. Money safety (never bypass)

- No endpoint marks a payment confirmed from browser state. Only a verified
  webhook (Gumroad Ping / signed providers) or super-admin bank reconciliation.
- Refunds/reversals are attested by an admin after checking the real account;
  an incoming refund notice never un-confirms a receipt.
- Every confirmed receipt posts one balanced journal; settlement is separate.
- Affiliate commissions are PENDING until a super-admin approves and pays.
