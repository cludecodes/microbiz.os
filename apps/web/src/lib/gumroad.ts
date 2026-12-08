/**
 * Gumroad checkout contract (ported from sehatset's BUILD_SPEC §9, adapted to
 * MicroBiz). The browser only ever sees public product permalinks — no seller
 * token, webhook secret or buyer payment data lives in the frontend.
 *
 * The reference we passed to the API checkout is echoed back by Gumroad in
 * `url_params[payment_id]`; the worker uses it to match the payment and confirm
 * through the single authoritative path (lib/billing.ts).
 */

/** Gumroad's overlay widget attaches itself to `window.Gumroad`. */
declare global {
  interface Window {
    Gumroad?: { init?: () => void };
  }
}

export const CHECKOUT_SUCCESS_EVENT = "microbiz:checkout-success";

/** Empty values and literal placeholders are ignored (fail closed). */
function publicLink(...values: (string | undefined)[]): string {
  for (const value of values) {
    if (!value) continue;
    const trimmed = value.trim();
    if (!trimmed || trimmed.endsWith("/l/")) continue;
    return trimmed;
  }
  return "";
}

const env = (import.meta.env ?? {}) as Record<string, string | undefined>;

/** One owner-configured permalink per sale type. */
export const GUMROAD_LINKS = {
  plan: publicLink(env.VITE_GUMROAD_PRODUCT_URL),
  digital: publicLink(env.VITE_GUMROAD_DIGITAL_PRODUCT_URL),
  lead: publicLink(env.VITE_GUMROAD_LEAD_PRODUCT_URL),
} as const;

export type GumroadKind = keyof typeof GUMROAD_LINKS;

export function gumroadLinkFor(kind: GumroadKind): string {
  return GUMROAD_LINKS[kind];
}

/** Minor units → whole-major string for Gumroad's Pay-What-You-Want `price`. */
export function majorMinor(minor: number): string {
  return (Math.trunc(minor) / 100).toFixed(2);
}

function withParams(base: string, params: [string, string][]): string {
  const usable = params.filter(([, value]) => Boolean(value));
  if (!base || usable.length === 0) return base;
  const hashAt = base.indexOf("#");
  const path = hashAt >= 0 ? base.slice(0, hashAt) : base;
  const hash = hashAt >= 0 ? base.slice(hashAt) : "";
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}${new URLSearchParams(usable).toString()}${hash}`;
}

/** Build the final overlay URL (price + identity + our payment reference). */
export function gumroadCheckoutUrl(input: {
  productUrl: string;
  amountMinor: number;
  reference: string;
  email?: string | null;
  userId?: string | null;
  workspaceId?: string | null;
}): string {
  const params: [string, string][] = [
    ["price", majorMinor(input.amountMinor)],
    ["wanted", "true"],
    ["payment_id", input.reference],
  ];
  if (input.email) params.push(["email", input.email]);
  if (input.userId) params.push(["user_id", input.userId]);
  if (input.workspaceId) params.push(["workspace_id", input.workspaceId]);
  return withParams(input.productUrl, params);
}

/** Load Gumroad's widget once, lazily, and rescan links rendered later. */
export function initGumroad(): void {
  if (document.getElementById("gumroad-widget-script")) {
    window.Gumroad?.init?.();
    return;
  }
  const script = document.createElement("script");
  script.id = "gumroad-widget-script";
  script.src = "https://gumroad.com/js/gumroad.js";
  script.async = true;
  script.onload = () => window.Gumroad?.init?.();
  document.head.appendChild(script);
}
