// Cloudflare Workers environment bindings.
import type { D1Database } from "@cloudflare/workers-types";

export interface Env {
  DB: D1Database;
  ENVIRONMENT?: string; // "development" | "production"
  // Payment provider webhook secrets. Fine to be absent until the payments
  // milestone; webhooks/checkouts for unconfigured providers fail closed.
  SAFEPAY_WEBHOOK_SECRET?: string;
  LEMON_SQUEEZY_WEBHOOK_SECRET?: string;
  // Owner-configured payment-link templates (one link per plan, sandbox first).
  SAFEPAY_CHECKOUT_URL_TEMPLATE?: string;
  LEMON_SQUEEZY_CHECKOUT_URL_TEMPLATE?: string;
  // Owner-configured manual pay-to identifiers (Raast wallet + IBAN) shown in checkout instructions.
  RAAST_PAY_TO?: string;
  RAAST_IBAN?: string;
  // Gumroad overlay checkout + Ping webhook (seller_id is the only auth).
  GUMROAD_SELLER_ID?: string;
  /** Optional HMAC-SHA256 secret for signed Pings; seller_id still required. */
  GUMROAD_WEBHOOK_SECRET?: string;
  GUMROAD_PRODUCT_URL?: string;
  GUMROAD_DIGITAL_PRODUCT_URL?: string;
  GUMROAD_LEAD_PRODUCT_URL?: string;
  // 32-byte base64 key for AES-256-GCM encrypted payout-profile details.
  // Without it, writing payout profiles fails closed with 501.
  PAYOUT_ENCRYPTION_KEY?: string;
}

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  locale: "en" | "ur";
  is_super_admin: 0 | 1;
}

export interface WorkspaceRow {
  id: string;
  name: string;
  slug: string;
  currency: "PKR" | "USD";
  locale: "en" | "ur";
  plan_id: string;
  archived: 0 | 1;
  created_at: string;
}

export interface MembershipRow {
  workspace_id: string;
  user_id: string;
  role: "owner" | "admin" | "manager" | "member";
  created_at: string;
}

export interface PlanRow {
  id: string;
  name: string;
  price_minor: number;
  currency: "PKR" | "USD";
  limits: string;
  features: string;
}

export interface SubscriptionRow {
  workspace_id: string;
  plan_id: string;
  status: "active" | "trialing" | "canceled" | "past_due";
}
