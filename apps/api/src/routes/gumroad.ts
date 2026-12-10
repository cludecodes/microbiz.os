import { Hono } from "hono";
import type { Env } from "../types";
import type { PaymentRow } from "../lib/billing";
import { confirmPayment } from "../lib/billing";
import { parseGumroadPing, verifyGumroadSignature } from "../lib/payments/adapters";
import { jsonError } from "../lib/http";
import { audit } from "../lib/ops";

/**
 * Gumroad Ping webhook (port of sehatset's contract, adapted to MicroBiz's
 * single authoritative confirm path).
 *
 * - Form-encoded server-to-server POST; no session, no CSRF cookie.
 * - Authentication is `seller_id === GUMROAD_SELLER_ID` (fail closed when the
 *   seller id is not configured). When `GUMROAD_WEBHOOK_SECRET` is configured,
 *   an HMAC-SHA256 signature over the raw body is also required (header
 *   `X-Gumroad-Signature`, `X-Signature` or `X-Hub-Signature-256`). Buyer identifiers are NEVER written to
 *   audit rows — only event names and our own payment/reference ids are.
 * - A successful Ping confirms the payment exactly once (idempotent replay),
 *   which activates plans, posts the ledger, delivers digital purchases and
 *   purchased leads, and mints pending affiliate commissions.
 * - Refund/chargeback/cancellation Pings are recorded but do NOT un-confirm a
 *   receipt: reversals require admin reconciliation against Gumroad, same as
 *   every other provider in this codebase.
 */
export const gumroadRoutes = new Hono<{ Bindings: Env }>();

const PAYMENT_COLUMNS =
  `SELECT id, workspace_id, plan_id, invoice_id, purchase_id, lead_purchase_id, provider, provider_txn_ref,
          amount_minor, fee_minor, currency, status, settlement_status, refund_minor
     FROM payments`;

gumroadRoutes.post("/", async (c) => {
  // Verify on the RAW bytes before parsing; URLSearchParams then parses the
  // exact same string so the signed payload is what we actually process.
  const rawBody = await c.req.text();
  if (c.env.GUMROAD_WEBHOOK_SECRET) {
    const signature =
      c.req.header("X-Gumroad-Signature") ??
      c.req.header("X-Signature") ??
      c.req.header("X-Hub-Signature-256");
    if (!(await verifyGumroadSignature(c.env.GUMROAD_WEBHOOK_SECRET, rawBody, signature ?? null))) {
      await audit(c, { action: "gumroad.webhook_invalid_signature", detail: { reason: "signature_mismatch" } });
      return jsonError(c, 401, "Invalid Gumroad Ping signature");
    }
  }
  const ping = parseGumroadPing(new URLSearchParams(rawBody));

  if (!c.env.GUMROAD_SELLER_ID || ping.sellerId !== c.env.GUMROAD_SELLER_ID) {
    await audit(c, { action: "gumroad.webhook_invalid_seller", detail: { reason: "seller_mismatch" } });
    return jsonError(c, 401, "Invalid Gumroad seller");
  }

  const reversed = ping.refunded || ping.chargebacked || ping.cancelled || ping.ended;
  if (reversed) {
    const reason = ping.refunded ? "refunded" : ping.chargebacked ? "chargebacked" : ping.cancelled ? "cancelled" : "ended";
    await audit(c, {
      action: "gumroad.webhook_reversal_received",
      detail: { reason, permalink: ping.permalink, order_id: ping.orderId },
    });
    return c.json({ received: true, kind: "reversal", confirmed: false, reason });
  }

  // Match by our own reference first (sent as url_params[payment_id]); the
  // Gumroad sale/order id is a fallback for links that omitted metadata.
  let payment: PaymentRow | null = null;
  if (ping.paymentRef) {
    payment = await c.env.DB.prepare(`${PAYMENT_COLUMNS} WHERE provider = 'gumroad' AND provider_txn_ref = ?`)
      .bind(ping.paymentRef)
      .first<PaymentRow>();
  }
  if (!payment && ping.orderId) {
    payment = await c.env.DB.prepare(
      `${PAYMENT_COLUMNS} WHERE provider = 'gumroad' AND (provider_txn_ref = ? OR id = ?)`
    )
      .bind(ping.orderId, ping.orderId)
      .first<PaymentRow>();
  }
  if (!payment) {
    // 200 so Gumroad does not retry forever; the event is auditable.
    await audit(c, { action: "gumroad.webhook_unmatched", detail: { permalink: ping.permalink } });
    return c.json({ received: true, matched: false, kind: "ignored" });
  }

  const result = await confirmPayment(c.env, {
    payment,
    feeMinor: 0,
    settledDirectly: false,
    reason: "webhook:gumroad",
  });
  if (!result.ok) return jsonError(c, 409, `Payment could not be confirmed: ${result.reason}`);

  await audit(c, {
    action: "gumroad.payment_confirmed",
    workspace_id: payment.workspace_id,
    target_type: "payment",
    target_id: payment.id,
    detail: {
      permalink: ping.permalink,
      order_id: ping.orderId,
      subscription_id: ping.subscriptionId,
      product_id: ping.productId,
      already_confirmed: result.alreadyConfirmed,
      plan_activated: result.planActivated,
      purchase_delivered: result.purchaseDelivered,
      lead_delivered: result.leadDelivered,
      commission_id: result.commissionId,
      journal_id: result.journalId,
    },
  });

  return c.json({
    received: true,
    matched: true,
    confirmed: true,
    already_confirmed: result.alreadyConfirmed,
    plan_activated: result.planActivated,
    invoice_paid: result.invoicePaid,
    purchase_delivered: result.purchaseDelivered,
    lead_delivered: result.leadDelivered,
    commission_id: result.commissionId,
    journal_id: result.journalId,
  });
});

export default gumroadRoutes;
