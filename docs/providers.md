# Payment providers, webhooks and ledger

This document is the integration contract every payment adapter must satisfy.
If a provider cannot satisfy it, the feature stays disabled — the codebase never
fakes a successful payment.

## Provider matrix

| Provider | Mode | Currency | Confirmation path | Secrets / config |
| -------- | ---- | -------- | ----------------- | ---------------- |
| Gumroad | hosted | PKR only | form-encoded Ping, `seller_id` validated (+ optional HMAC) | `GUMROAD_SELLER_ID`, `GUMROAD_PRODUCT_URL` / `_DIGITAL_` / `_LEAD_` |
| Bank transfer | manual | PKR | super-admin reconciliation | none |
| Raast | manual | PKR | super-admin reconciliation | `RAAST_PAY_TO`, `RAAST_IBAN` (instructions) |
| Payoneer | manual | USD | super-admin reconciliation | none |

Safepay and Lemon Squeezy are **retired**: they are not offered at checkout,
their webhook paths were removed, and their secret env vars are gone from the
worker. Historical payment rows may still carry those provider names.

Rules shared by all adapters:

- Secrets live only in Cloudflare Worker secrets (`wrangler secret put`) or a
  gitignored local `.dev.vars`. Never in `wrangler.jsonc`, never in the SPA.
- The browser is never trusted. Only a verified Gumroad Ping or an admin-checked
  real receipt may move a payment to `confirmed`.
- Checkouts are idempotent on `payments.idempotency_key`; replays of a Gumroad
  Ping are idempotent through `confirmPayment` (one journal, one delivery).
- Currency is re-checked server-side before creating a checkout: Gumroad and
  bank/Raast only settle PKR, Payoneer only USD (422 on mismatch).
- A payment links to at most one plan; plan activation and the ledger journal
  happen only after the guarded status update succeeds.
- We never store card numbers, CVV, bank passwords or OTPs.

## Gumroad checkout + Ping

Public permalinks are configured as Worker vars (`GUMROAD_SELLER_ID`,
`GUMROAD_PRODUCT_URL` for plans, `GUMROAD_DIGITAL_PRODUCT_URL`,
`GUMROAD_LEAD_PRODUCT_URL`) and matching `VITE_GUMROAD_*_URL` values on the web
app. The worker builds a Pay-What-You-Want link with `price`, `wanted=true` and
`payment_id=<our reference>`; the browser adds signed-in identity fields
(`email`, `user_id`, `workspace_id`) and opens Gumroad's overlay widget
(`https://gumroad.com/js/gumroad.js`, `data-gumroad-single-product="true"`).
With no seller id/permalink the provider fails closed (501). Gumroad is
**PKR-only** by owner decision.

`POST /api/webhooks/gumroad` accepts a form-encoded Ping:

```text
seller_id=..., permalink=https://gumroad.com/l/<slug>, order_id=GR-...,
url_params[payment_id]=MB-XXXXXXXX, url_params[user_id]=...
```

- Missing/mismatched `seller_id` → 401 + audited event; **no buyer PII is
  logged**. `url_params[...]` bracket keys and JSON `url_params` are supported.
- Optional `GUMROAD_WEBHOOK_SECRET` adds HMAC-SHA256 verification over the raw
  body (`X-Gumroad-Signature` / `X-Signature` / `X-Hub-Signature-256`, hex or
  `sha256=<hex>`); missing/invalid signature → 401. Without the secret the
  seller-id-only mode is active.
- A paid Ping calls the same `confirmPayment` used by the admin path: guarded
  status update → plan activation → balanced journal → digital/lead delivery →
  pending 10% affiliate commission. Replays are idempotent.
- Refund/chargeback/cancellation Pings are acknowledged and audited but never
  un-confirm a receipt; admin reconciliation handles reversals.

## Manual receipt reconciliation

1. Owner starts a bank/Raast/Payoneer checkout → `payments` row in
   `awaiting_confirmation` with a unique `MB-XXXXXXXX` reference (shown in the
   Billing UI and in the provider instructions). Raast instructions additionally
   show the owner-configured pay-to wallet (`03044732782`) and IBAN
   (`PK48JCMA2209923044732782`); Payoneer and bank stay generic.
2. Customer transfers the exact amount with that reference.
3. A super admin checks the real statement and calls
   `POST /api/admin/payments/:id/confirm` with
   `{amount_minor, reference?, fee_minor?}`.
4. The server refuses hosted (Gumroad) payments (409), wrong amounts/references
   (409, recorded in `bank_settlements` as `mismatch`), and non-pending statuses.
5. On success: `status=confirmed`, `settlement_status=settled`, `settled_at` set,
   `bank_settlements` row `settled`, plan activated, ledger journal posted.

## Ledger sign convention

Accounts (per workspace, per currency):

| Account | Type | Increases with |
| ------- | ---- | -------------- |
| `gross_receipts` | revenue | CREDIT |
| `processing_fees` | expense | DEBIT |
| `refunds` | contra-revenue | DEBIT |
| `available_balance` | asset (held by provider) | DEBIT |
| `settled_bank` | asset (in owner's bank) | DEBIT |
| `payout_fees` | expense | DEBIT |
| `commission_expense` | expense | DEBIT |

Journals are validated **before** insert by `validateJournal` (balanced, one
currency, positive integer minor units). Examples:

- Gumroad receipt ₨1,500: `DR available_balance 1,500 · CR gross_receipts 1,500`
  (a provider fee is only posted when actually reported; Ping reports none).
- Bank/Raast receipt ₨4,500: `DR settled_bank 4,500 · CR gross_receipts 4,500`
- Refund ₨500 before payout: `DR refunds 500 · CR available_balance 500`
- Refund ₨500 after payout: `DR refunds 500 · CR settled_bank 500`
- Provider payout ₨1,500 to bank: `DR settled_bank 1,500 · CR available_balance 1,500`

Settlement is tracked independently of payment status: a confirmed Gumroad
payment can remain `settlement_status=pending` until payout.

## Settlement marking

`POST /api/admin/payments/:id/settle` is a super-admin action performed after
the real bank credit is checked. It refuses:

- manual providers (they settle at confirmation),
- payments already settled/inapplicable,
- a received amount larger than `amount - fee - refund` (409).

Any shortfall is recorded as a `payout_fees` expense. The payout reference is
stored in the audit log; our `MB-…` payment reference is never overwritten.
Automatically pulling provider payout reports remains **flagged for approval**.

## Refunds

`POST /api/admin/payments/:id/refund` records a refund the admin has already
executed in the provider dashboard or bank. It is deliberately not an automated
provider API call (that remains flagged). Rules:

- only `confirmed`/`refunded` payments; partial refunds allowed;
- `amount_minor` must be positive and at most `amount - refund_minor`;
- the guarded `UPDATE … WHERE refund_minor = <old>` prevents concurrent
  over-refunds;
- if the receipt was already settled, the journal credits `settled_bank`;
  otherwise it credits `available_balance`;
- an invoice already marked `paid` stays paid when refunded.

## Payout profiles

Owners register payout targets through
`/api/billing/workspace/:id/payout-profiles/:kind` (`bank_raast`, `payoneer`).
Details are an allowlisted object (`account_title`, `account_number`/`iban`,
`bank_name`, `swift`, Payoneer email, country, note) encrypted with AES-256-GCM
before insert. Reads return a masked preview only. Card numbers, CVVs, banking
passwords and OTPs are rejected by strict validation. A missing/invalid
`PAYOUT_ENCRYPTION_KEY` makes writes fail closed with 501.

## Invoice payment links

`POST /api/invoices/:workspaceId/:docId/payment-link` turns a **sent** invoice
into one payable intent for its full total:

- Gumroad → Ping confirmation;
- bank/Raast/Payoneer → admin verifies the real receipt against the `MB-…`
  reference.

An invoice becomes `paid` only when confirmed receipts cover its full total.
