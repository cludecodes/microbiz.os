import { describe, it, expect } from "vitest";
import { parseGumroadPing, verifyGumroadSignature } from "../src/lib/payments/adapters";

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [key, value] of Object.entries(fields)) f.set(key, value);
  return f;
}

describe("Gumroad Ping parser", () => {
  it("parses seller id, bracket url_params and reversal flags", () => {
    const ping = parseGumroadPing(
      form({
        seller_id: "7367341324343",
        permalink: "https://gumroad.com/l/microbiz-starter",
        email: "BUYER@Example.com",
        order_id: "ORD-123",
        "url_params[payment_id]": "GR-ABC123",
        "url_params[user_id]": "user-42",
        refunded: "false",
        cancelled_at: "",
      })
    );
    expect(ping.sellerId).toBe("7367341324343");
    expect(ping.permalink).toBe("microbiz-starter");
    expect(ping.orderId).toBe("ORD-123");
    expect(ping.paymentRef).toBe("GR-ABC123");
    expect(ping.userId).toBe("user-42");
    expect(ping.email).toBe("buyer@example.com");
    expect(ping.refunded).toBe(false);
    expect(ping.cancelled).toBe(false);
  });

  it("accepts JSON url_params and flags with truthy strings", () => {
    const ping = parseGumroadPing(
      form({
        sellerId: "seller-9",
        product_permalink: "microbiz-pro",
        id: "SALE-9",
        url_params: JSON.stringify({ payment_id: "GR-XYZ", workspace_id: "ws-1" }),
        refunded_at: "2026-01-01T00:00:00Z",
      })
    );
    expect(ping.sellerId).toBe("seller-9");
    expect(ping.permalink).toBe("microbiz-pro");
    expect(ping.paymentRef).toBe("GR-XYZ");
    expect(ping.orderId).toBe("SALE-9");
    expect(ping.refunded).toBe(true);
  });

  it("normalizes falsy flags and missing metadata to empty values", () => {
    const ping = parseGumroadPing(
      form({ seller_id: "s", cancelled: "false", chargebacked: "0", ended: "null", url_params: "not json" })
    );
    expect(ping.cancelled).toBe(false);
    expect(ping.chargebacked).toBe(false);
    expect(ping.ended).toBe(false);
    expect(ping.paymentRef).toBe("");
    expect(ping.permalink).toBe("");
  });
});

describe("Gumroad Ping signature", () => {
  const secret = "test-gumroad-webhook-secret";
  const body = "seller_id=123&url_params%5Bpayment_id%5D=GR-1";

  it("accepts a correct HMAC-SHA256 (bare or sha256= prefixed)", async () => {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const digest = Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))), (b) => b.toString(16).padStart(2, "0")).join("");
    expect(await verifyGumroadSignature(secret, body, digest)).toBe(true);
    expect(await verifyGumroadSignature(secret, body, `sha256=${digest.toUpperCase()}`)).toBe(true);
    expect(await verifyGumroadSignature(secret, `${body}x`, digest)).toBe(false);
    expect(await verifyGumroadSignature(secret, body, "deadbeef")).toBe(false);
    expect(await verifyGumroadSignature(secret, body, null)).toBe(false);
  });
});
