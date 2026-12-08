# Deployment guide (Cloudflare, free tier)

## 1. Cloudflare account + tools

```bash
npx wrangler login
```

## 2. Create the real D1 database

```bash
cd apps/api
npx wrangler d1 create microbiz
```

Copy the printed `database_id` into `apps/api/wrangler.jsonc` (replacing
`local-dev-placeholder`). Then apply migrations remotely and seed:

```bash
npm run db:migrate:remote
npm run db:seed:remote
```

## 3. Secrets (server-side only — never in wrangler.jsonc)

```bash
npx wrangler secret put SAFEPAY_WEBHOOK_SECRET
npx wrangler secret put LEMON_SQUEEZY_WEBHOOK_SECRET
# Optional per-plan hosted checkout links (see docs/providers.md)
npx wrangler secret put SAFEPAY_CHECKOUT_URL_TEMPLATE
npx wrangler secret put LEMON_SQUEEZY_CHECKOUT_URL_TEMPLATE
# Gumroad (sehatset-style): seller id authenticates Ping; public permalinks
npx wrangler secret put GUMROAD_SELLER_ID
# Optional: HMAC-SHA256 verification of Ping signatures over the raw body
npx wrangler secret put GUMROAD_WEBHOOK_SECRET
# Permalinks may also be set as plain vars with `wrangler deploy --var`
npx wrangler secret put GUMROAD_PRODUCT_URL
npx wrangler secret put GUMROAD_DIGITAL_PRODUCT_URL
npx wrangler secret put GUMROAD_LEAD_PRODUCT_URL
# Encrypts payout-profile account details (AES-256-GCM). Generate once:
#   openssl rand -base64 32
npx wrangler secret put PAYOUT_ENCRYPTION_KEY
# Raast pay-to wallet + IBAN shown in manual checkout instructions (Raast only)
npx wrangler secret put RAAST_PAY_TO
npx wrangler secret put RAAST_IBAN
```

Checkout and webhooks fail closed (501/401) until these are configured; saving
payout profiles fails closed (501) without `PAYOUT_ENCRYPTION_KEY`. Never put
real credentials in `wrangler.jsonc` or any committed file. Rotating the payout
key makes existing profiles undecryptable — owners must re-enter them.

```bash
# apply the M5b/M6 indexes (payout profiles, invoice payments, analytics reads)
npm run db:migrate:remote
```

## 4. Deploy the worker

```bash
npm run deploy        # in apps/api
```

`ENVIRONMENT` defaults to production (secure cookies on HTTPS). In production
the Worker serves the SPA statically (or use a Pages project for `apps/web/dist`
connected to the same `/api` custom domain).
TODO(M4): add `assets` binding in wrangler.jsonc to serve the built SPA from the
same Worker, or attach a Pages project and route `*/api/*` to this Worker.

## 5. Frontend

```bash
cd apps/web && npm run build   # outputs dist/
npx wrangler pages deploy dist --project-name microbiz-web
```

PWA: `manifest.webmanifest` + `sw.js` are served from `public/` automatically.

## 6. Payment provider onboarding (M5)

1. Create the provider account in **sandbox** first (Safepay / Lemon Squeezy).
2. Create one payment link per plan in the provider dashboard.
3. Set the webhook endpoint to `https://<api-domain>/api/webhooks/safepay` or
   `/api/webhooks/lemonsqueezy`.
4. Store the signing secret and link template with `wrangler secret put`
   (names above), then redeploy so the Worker sees them.
5. Send a sandbox event and confirm: invalid signature → 401, valid event with
   the wrong amount → 409 and the payment stays pending, valid event → 200 with
   `confirmed: true`, plan switched and one balanced ledger journal.
6. Only then switch the provider dashboard to live mode. See
   [docs/providers.md](providers.md) for payload contracts and the ledger rules.

## 6b. Live deployment topology (verified)

The current production setup:

- **Frontend**: Vercel project `microbiz.os` → `https://microbizos.vercel.app`
  (production branch `main`; GitHub auto-deploy and the
  `.github/workflows/vercel.yml` manual dispatch both deploy it).
- **API**: Cloudflare Worker `microbiz-api` at
  `https://microbiz-api.microbiz-os-cludecodes.workers.dev`, D1 database
  `microbiz` (APAC).
- **Join**: `vercel.json` forwards `/api/:path*` to the Worker **before** the
  SPA fallback rewrite. The API stays same-origin, so `SameSite=Lax` cookies
  and the CSRF double-submit keep working with no CORS configuration.
- Every API change needs `npm run deploy` (worker) + D1 migrations; Vercel
  deploys only the SPA.

Post-change verification (run against `https://microbizos.vercel.app`):

```bash
# 1. JSON not HTML from the API (proof the rewrite works)
curl -s https://microbizos.vercel.app/api/health
# 2. CSRF + register/login round-trip with cookies (same session)
# 3. An unknown /api path must return {"error":"Not found"} from the Worker
```

## 7. Post-deploy checks

- `GET /api/health` → 200
- `GET /api/ready` → 200 (D1 reachable)
- Register a user, create a workspace, add a member by email, verify the audit
  log in the super-admin view.
- Confirm cookies are `Secure; HttpOnly; SameSite=Lax` in production.
- Billing: hosted checkout returns 501 until secrets exist (expected); a bank
  checkout creates an `awaiting_confirmation` payment with an `MB-…` reference.
- Payout profiles: saving works only with `PAYOUT_ENCRYPTION_KEY`; the response
  must show a masked account (never the full IBAN/account number).
- Invoice payment link: create one for a sent invoice; confirm it via a sandbox
  webhook (hosted) or admin reconciliation (bank) and verify the invoice becomes
  `paid` with a balanced ledger journal.
- Settlement: mark a hosted payout settled with the real bank amount and verify
  the `payout_fees` shortfall posting.
- Super-admin analytics: `GET /api/admin/analytics` returns 200 for a super
  admin and derived, provider-verified financial figures; normal users receive
  403. CSV export uses verified rows only.
- Super-admin `/api/admin/ledger` shows balanced journals only; no seeded rows.

## Rollback

Wrangler keeps versions: `npx wrangler rollback` reverts to the previous
deployment.
