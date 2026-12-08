/**
 * Payment adapter layer (M5).
 *
 * Two kinds of providers:
 *  - hosted (safepay, lemonsqueezy): customer is redirected to a provider
 *    checkout page; confirmation arrives ONLY via a signature-verified webhook.
 *  - manual (bank, raast, payoneer): customer sends a transfer with a
 *    reference code; an admin confirms against the real bank/provider receipt.
 *
 * Hosted checkout requires BOTH the webhook secret and a checkout URL template
 * configured by the owner (payment-link per plan). Without them the adapter
 * fails closed — there is no fake checkout URL in this codebase.
 *
 * Webhook payload contracts:
 *  - Lemon Squeezy: official shape (meta.event_id/event_name, data.id,
 *    data.attributes.total in cents, custom reference in meta.custom_data).
 *  - Safepay: normalized contract documented in docs/providers.md; the exact
 *    live payload must be re-verified against Safepay docs during sandbox
 *    onboarding before enabling in production.
 */

import type { Env } from "../../types";
import { PROVIDER_CAPABILITIES, formatMoney, type BillingProvider, type CurrencyCode } from "@microbiz/shared";

export class PaymentProviderNotConfigured extends Error {
  constructor(provider: BillingProvider, what: string) {
    super(`PAYMENT_PROVIDER_NOT_CONFIGURED:${provider} — ${what}`);
    this.name = "PaymentProviderNotConfigured";
  }
}

export interface CheckoutInput {
  reference: string;
  amountMinor: number;
  currency: CurrencyCode;
  /** Plan name (subscriptions) or a short subject (invoice payments). */
  planName: string;
  /** Optional human label used in manual instructions, e.g. "invoice INV-0001". */
  label?: string;
  /** Gumroad product URL to use (one owner-configured permalink per sale type). */
  productKind?: "plan" | "digital" | "lead";
}

export interface CheckoutSession {
  mode: "hosted" | "manual";
  redirectUrl: string | null;
  instructions: string;
}

export function isProviderConfigured(env: Env, provider: BillingProvider): boolean {
  if (provider === "bank" || provider === "raast" || provider === "payoneer") return true;
  if (provider === "gumroad") return gumroadProductUrl(env, "plan") !== null && Boolean(env.GUMROAD_SELLER_ID);
  if (provider === "safepay") {
    return Boolean(env.SAFEPAY_WEBHOOK_SECRET && env.SAFEPAY_CHECKOUT_URL_TEMPLATE);
  }
  return Boolean(env.LEMON_SQUEEZY_WEBHOOK_SECRET && env.LEMON_SQUEEZY_CHECKOUT_URL_TEMPLATE);
}

/** Owner-configured Gumroad permalinks. Placeholder URLs are treated as
 *  unconfigured (fail closed — no fake checkout link). */
export function gumroadProductUrl(env: Env, kind: "plan" | "digital" | "lead"): string | null {
  const value =
    kind === "digital"
      ? env.GUMROAD_DIGITAL_PRODUCT_URL
      : kind === "lead"
        ? env.GUMROAD_LEAD_PRODUCT_URL
        : env.GUMROAD_PRODUCT_URL;
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.endsWith("/l/")) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function createCheckoutSession(env: Env, provider: BillingProvider, input: CheckoutInput): CheckoutSession {
  const cap = PROVIDER_CAPABILITIES[provider];
  if (!cap.currencies.includes(input.currency)) {
    throw new Error(`PROVIDER_CURRENCY_MISMATCH:${provider} does not settle ${input.currency}`);
  }

  if (cap.mode === "manual") {
    const subject = input.label ?? `${input.planName} plan`;
    const after = input.label
      ? "The invoice is marked paid only after an admin verifies the real receipt."
      : "The plan activates only after an admin verifies the real receipt.";
    // Owner-configured Raast wallet + IBAN shown in checkout instructions.
    // Absent values keep the generic instructions unchanged (Payoneer included).
    const payTo = provider === "raast" ? env.RAAST_PAY_TO?.trim() : "";
    const iban = provider === "raast" ? env.RAAST_IBAN?.trim() : "";
    const target = payTo || iban
      ? ` to ${[payTo, iban ? `IBAN ${iban}` : ""].filter(Boolean).join(" (")}${iban && payTo ? ")" : ""}`
      : "";
    return {
      mode: "manual",
      redirectUrl: null,
      instructions:
        `Send ${formatMoney(input.amountMinor, input.currency)} for ${subject}${target} via ${cap.label}, ` +
        `using reference ${input.reference}. ${after}`,
    };
  }

  if (!isProviderConfigured(env, provider)) {
    throw new PaymentProviderNotConfigured(
      provider,
      "webhook secret and checkout URL template must be configured before hosted checkout is enabled"
    );
  }

  if (provider === "gumroad") {
    const base = gumroadProductUrl(env, input.productKind ?? "plan")!;
    const url = new URL(base);
    // Pay-What-You-Want: the browser adds email/user_id/workspace_id at click
    // time; the reference comes back in Ping as url_params[payment_id].
    url.searchParams.set("price", (Math.trunc(input.amountMinor) / 100).toFixed(2));
    url.searchParams.set("wanted", "true");
    url.searchParams.set("payment_id", input.reference);
    return {
      mode: "hosted",
      redirectUrl: url.toString(),
      instructions: "Complete payment on Gumroad. Your plan/sale activates after Gumroad's Ping webhook confirms it.",
    };
  }

  const template =
    provider === "safepay" ? env.SAFEPAY_CHECKOUT_URL_TEMPLATE! : env.LEMON_SQUEEZY_CHECKOUT_URL_TEMPLATE!;
  const url = new URL(template);
  if (provider === "lemonsqueezy") {
    url.searchParams.set("checkout[custom][reference]", input.reference);
  } else {
    url.searchParams.set("reference", input.reference);
  }
  return {
    mode: "hosted",
    redirectUrl: url.toString(),
    instructions: "You will be redirected to the provider's secure checkout. The plan activates after their signed webhook confirms payment.",
  };
}

// ------------------------------------------------------------------ webhooks

export interface NormalizedEvent {
  eventId: string;
  eventType: string;
  /** Our reference code, used to match the payment row. */
  reference: string | null;
  /** Provider-side transaction id, stored for support/reconciliation. */
  providerTxnRef: string | null;
  amountMinor: number | null;
  currency: CurrencyCode | null;
  feeMinor: number;
  status: "succeeded" | "failed" | "refunded" | "other";
  raw: Record<string, unknown>;
}

export type ParseResult = { ok: true; event: NormalizedEvent } | { ok: false; reason: string };

const CURRENCY_SET = new Set(["PKR", "USD"]);

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function asMinor(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return null;
}

function asCurrency(value: unknown): CurrencyCode | null {
  const s = asString(value)?.toUpperCase();
  return s && CURRENCY_SET.has(s) ? (s as CurrencyCode) : null;
}

function statusFrom(value: string | null): NormalizedEvent["status"] {
  const s = (value ?? "").toLowerCase();
  if (["succeeded", "success", "paid", "completed", "captured", "confirmed"].includes(s)) return "succeeded";
  if (["failed", "declined", "canceled", "cancelled", "void", "expired"].includes(s)) return "failed";
  if (["refunded", "refund"].includes(s)) return "refunded";
  return "other";
}

/**
 * Safepay normalized sandbox contract (see docs/providers.md):
 * {
 *   "id": "evt_...", "event": "payment.succeeded",
 *   "data": { "reference": "MB-XXXXXXXX", "tracker": "track_...",
 *             "amount_minor": 150000, "amount": "1500.00",
 *             "currency": "PKR", "fee_minor": 30000, "status": "succeeded" }
 * }
 */
export function parseSafepayEvent(rawBody: string): ParseResult {
  let payload: Record<string, unknown>;
  try {
    payload = asRecord(JSON.parse(rawBody));
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
  const eventId = asString(payload.id);
  if (!eventId) return { ok: false, reason: "missing_event_id" };
  const data = asRecord(payload.data);
  const currency = asCurrency(data.currency);
  const amountMinor = asMinor(data.amount_minor) ?? asMinor(data.amount);
  const status = statusFrom(asString(data.status) ?? asString(payload.event)?.split(".").pop() ?? null);

  return {
    ok: true,
    event: {
      eventId,
      eventType: asString(payload.event) ?? "unknown",
      reference: asString(data.reference) ?? asString(data.order_id),
      providerTxnRef: asString(data.tracker) ?? asString(data.transaction_id),
      amountMinor,
      currency,
      feeMinor: asMinor(data.fee_minor) ?? 0,
      status,
      raw: payload,
    },
  };
}

/**
 * Lemon Squeezy official webhook shape:
 * { meta: { event_id, event_name, custom_data?: { reference } },
 *   data: { id, type, attributes: { total (cents), currency, status, identifier } } }
 */
export function parseLemonSqueezyEvent(rawBody: string): ParseResult {
  let payload: Record<string, unknown>;
  try {
    payload = asRecord(JSON.parse(rawBody));
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
  const meta = asRecord(payload.meta);
  const eventId = asString(meta.event_id);
  if (!eventId) return { ok: false, reason: "missing_event_id" };
  const data = asRecord(payload.data);
  const attrs = asRecord(data.attributes);
  const custom = asRecord(meta.custom_data);
  const eventName = asString(meta.event_name) ?? "unknown";
  const status = eventName.startsWith("refund")
    ? "refunded"
    : statusFrom(asString(attrs.status) ?? eventName);

  return {
    ok: true,
    event: {
      eventId,
      eventType: eventName,
      reference: asString(custom.reference) ?? asString(attrs.identifier),
      providerTxnRef: asString(data.id),
      amountMinor: asMinor(attrs.total),
      currency: asCurrency(attrs.currency),
      feeMinor: 0,
      status,
      raw: payload,
    },
  };
}

// ------------------------------------------------------------- gumroad ping

/** Gumroad Ping is a form-encoded server-to-server POST (never a browser
 *  request). Seller identity is the only authentication. Buyer identifiers
 *  are parsed for matching/claiming but NEVER written to audit rows. */
export interface GumroadPing {
  sellerId: string;
  /** Product permalink slug, e.g. `microbiz-starter`. */
  permalink: string;
  /** Gumroad sale/order id (provider-side transaction id). */
  orderId: string;
  subscriptionId: string;
  productId: string;
  email: string;
  userId: string;
  /** Our payment reference, sent as url_params[payment_id] in the checkout link. */
  paymentRef: string;
  refunded: boolean;
  chargebacked: boolean;
  cancelled: boolean;
  ended: boolean;
}

/** The parser only needs `.get(name)` — FormData and URLSearchParams both
 *  satisfy this, so the route can verify a signature on the RAW body first and
 *  parse the same bytes without re-reading the request stream. */
export interface PingFields {
  get(name: string): FormDataEntryValue | null;
}

function pingText(value: FormDataEntryValue | null): string {
  return typeof value === "string" ? value.trim() : "";
}

function pingTruthy(value: FormDataEntryValue | null): boolean {
  const text = pingText(value).toLowerCase();
  return Boolean(text) && !["false", "0", "no", "off", "null"].includes(text);
}

function slugOf(value: string): string {
  if (!value) return "";
  try {
    return new URL(value).pathname.split("/").filter(Boolean).pop() ?? "";
  } catch {
    return value.replace(/^.*\//, "");
  }
}

/**
 * Verify a signed Ping: HMAC-SHA256 over the RAW form body. Accepts a bare
 * 64-hex digest or `sha256=<hex>` (GitHub-style). Timing-safe comparison.
 * When no secret is configured the webhook stays in sehatset's seller_id-only
 * mode; a configured secret fails closed if the header is missing/wrong.
 */
export async function verifyGumroadSignature(
  secret: string,
  rawBody: string,
  signatureHeader: string | null
): Promise<boolean> {
  const provided = (signatureHeader ?? "").trim().replace(/^sha256=/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(provided)) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody)));
  const expected = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  let diff = provided.length ^ expected.length;
  for (let i = 0; i < Math.max(provided.length, expected.length); i++) {
    diff |= (provided.charCodeAt(i) || 0) ^ (expected.charCodeAt(i) || 0);
  }
  return diff === 0;
}

export function parseGumroadPing(form: PingFields): GumroadPing {
  const value = (name: string) => form.get(name);
  const param = (name: string): string => {
    const bracket = value(`url_params[${name}]`);
    if (pingText(bracket)) return pingText(bracket);
    const camel = value(`urlParams[${name}]`);
    if (pingText(camel)) return pingText(camel);
    const raw = pingText(value("url_params"));
    if (raw) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const field = (parsed as Record<string, unknown>)[name];
          if (typeof field === "string" && field.trim()) return field.trim();
        }
      } catch {
        // Malformed metadata is ignored; bracket keys above still work.
      }
    }
    return "";
  };
  const first = (...values: string[]) => values.find((v) => Boolean(v)) ?? "";

  return {
    sellerId: pingText(value("seller_id")) || pingText(value("sellerId")),
    permalink: slugOf(
      first(pingText(value("permalink")), pingText(value("product_permalink")), param("permalink"))
    ),
    orderId: first(
      pingText(value("order_id")),
      param("order_id"),
      pingText(value("id")),
      pingText(value("sale_id"))
    ),
    subscriptionId: first(pingText(value("subscription_id")), param("subscription_id")),
    productId: first(pingText(value("product_id")), param("product_id")),
    email: first(pingText(value("email")), pingText(value("buyer_email")), param("email")).toLowerCase(),
    userId: first(param("user_id"), param("user_id[]"), pingText(value("user_id"))),
    paymentRef: first(param("payment_id"), pingText(value("payment_id"))),
    refunded: pingTruthy(value("refunded")) || pingTruthy(value("refunded_at")),
    chargebacked: pingTruthy(value("chargebacked")) || pingTruthy(value("chargebacked_at")),
    cancelled:
      pingTruthy(value("cancelled")) ||
      pingTruthy(value("cancelled_at")) ||
      pingTruthy(value("subscription_cancelled_at")),
    ended: pingTruthy(value("ended")) || pingTruthy(value("ended_at")),
  };
}
