/**
 * Gumroad integration test (sehatset-style Ping webhook, adapted to MicroBiz).
 *
 * Covers: configured provider + hosted checkout link, seller_id authentication
 * (401 and audit), idempotent confirmation through Gumroad Ping, plan
 * activation, no buyer PII in audit rows, reversal notices, and a Gumroad-paid
 * digital purchase delivered through the same confirm path.
 *
 * Run: node test/gumroad.mjs
 */

import { execSync } from "node:child_process";
import process from "node:process";
import { req, check, registerUser, setPort, BASE, clearLocalRateLimits, bootWrangler, waitForHealth, printAndExit , unlockApps } from "./http.mjs";

const PORT = 9800 + (Date.now() % 40);
const SELLER = "test-seller-123";

async function sign(body) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode("test-gumroad-webhook-secret"),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Gumroad Ping is form-encoded and CSRF-exempt — send it raw and signed. */
async function ping(fields) {
  for (let attempt = 0; ; attempt++) {
    try {
      const body = new URLSearchParams(fields).toString();
      const res = await fetch(`${BASE()}/api/webhooks/gumroad`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
          "X-Gumroad-Signature": await sign(body),
        },
        body,
      });
      const json = res.headers.get("content-type")?.includes("application/json") ? await res.json() : null;
      return { status: res.status, json };
    } catch (err) {
      if (attempt >= 3) throw err;
      await new Promise((r) => setTimeout(r, 700));
    }
  }
}

async function main() {
  console.log("== Gumroad test: preparing local database ==");
  clearLocalRateLimits();
  execSync("npx wrangler d1 migrations apply microbiz --local", { stdio: "ignore", shell: true });

  console.log(`== Gumroad test: starting wrangler dev on :${PORT} ==`);
  setPort(PORT);
  const kill = bootWrangler(PORT);

  try {
    await waitForHealth(BASE());
    console.log("== Gumroad test: running flow ==");

    const A = await registerUser("gumroad");
    unlockApps(A.workspace.id);
    const wsId = A.workspace.id;

    // ---- provider + hosted checkout --------------------------------------------
    const providers = await req("api/billing/providers");
    const gum = (providers.json?.providers ?? []).find((p) => p.provider === "gumroad" || p.id === "gumroad");
    check("Gumroad appears in the provider list as configured", gum?.configured === true, JSON.stringify(gum));

    const checkout = await req(`api/billing/workspace/${wsId}/checkout`, {
      method: "POST",
      jar: A.jar,
      csrf: A.csrf,
      body: { plan_id: "starter", provider: "gumroad" },
    });
    check("Gumroad plan checkout returns 201", checkout.status === 201, `got ${checkout.status} ${JSON.stringify(checkout.json)}`);
    const reference = checkout.json?.payment?.provider_txn_ref;
    const url = checkout.json?.checkout?.redirectUrl ?? "";
    check("checkout URL is a Gumroad permalink with PWYW price", url.includes("gumroad.com/l/microbiz-test-plan") && url.includes("wanted=true") && url.includes("price=1500.00"), url);
    check("checkout URL carries our payment reference", url.includes(`payment_id=${reference}`), url);

    // ---- seller authentication -------------------------------------------------
    const badPing = await ping({ seller_id: "attacker", "url_params[payment_id]": reference, order_id: "ORD-1" });
    check("Ping with wrong seller id is rejected (401)", badPing.status === 401, `got ${badPing.status}`);

    // Signature check fails closed before any seller/payment processing.
    const badSig = await fetch(`${BASE()}/api/webhooks/gumroad`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Gumroad-Signature": "deadbeef" },
      body: `seller_id=${SELLER}&order_id=ORD-1`,
    });
    check("Ping with invalid signature is rejected (401)", badSig.status === 401, `got ${badSig.status}`);

    const preMe = await req("api/auth/me", { jar: A.jar });
    check("plan not activated before Ping", preMe.json?.workspaces?.[0]?.plan_id === "free", JSON.stringify(preMe.json?.workspaces?.[0]));

    // ---- valid Ping confirms through the authoritative path --------------------
    const validPing = await ping({
        seller_id: SELLER,
        permalink: "https://gumroad.com/l/microbiz-test-plan",
        email: "buyer@example.com", // never written to audit rows
        order_id: "GR-SALE-1",
        "url_params[payment_id]": reference,
        "url_params[user_id]": A.user.id,
      });
    check("valid Ping confirms the payment", validPing.status === 200 && validPing.json?.confirmed === true, `got ${validPing.status} ${JSON.stringify(validPing.json)}`);
    check("Ping reports the activated plan", validPing.json?.plan_activated === "starter", JSON.stringify(validPing.json));

    const postMe = await req("api/auth/me", { jar: A.jar });
    check("workspace plan activated to starter", postMe.json?.workspaces?.[0]?.plan_id === "starter", JSON.stringify(postMe.json?.workspaces?.[0]));

    // No buyer PII in the audit detail (port of sehatset's privacy rule).
    const auditRows = execSync(
      `npx wrangler d1 execute microbiz --local --command "SELECT detail FROM audit_logs WHERE action = 'gumroad.payment_confirmed' ORDER BY ts DESC LIMIT 1" --json`,
      { encoding: "utf8", shell: true }
    );
    const detail = (JSON.parse(auditRows)[0]?.results ?? [])[0]?.detail ?? "";
    check("confirm audit contains no buyer email/user id", !detail.includes("buyer@example.com") && !detail.includes(A.user.id), String(detail));

    // Replay is idempotent — no second activation/journal.
    const replay = await ping({ seller_id: SELLER, order_id: "GR-SALE-1", "url_params[payment_id]": reference });
    check("Ping replay is idempotent", replay.status === 200 && replay.json?.already_confirmed === true, `got ${replay.status} ${JSON.stringify(replay.json)}`);

    // Reversal notices are acknowledged but never un-confirm a receipt.
    const refund = await ping({ seller_id: SELLER, order_id: "GR-SALE-1", refunded: "true", "url_params[payment_id]": reference });
    check("refund Ping acknowledged without un-confirming", refund.status === 200 && refund.json?.confirmed === false && refund.json?.reason === "refunded", JSON.stringify(refund.json));
    const stillStarter = await req("api/auth/me", { jar: A.jar });
    check("plan stays active after a refund notice", stillStarter.json?.workspaces?.[0]?.plan_id === "starter", JSON.stringify(stillStarter.json?.workspaces?.[0]));

    // ---- Gumroad-paid digital purchase ----------------------------------------
    const prod = await req(`api/digital/${wsId}`, {
      method: "POST",
      jar: A.jar,
      csrf: A.csrf,
      body: { name: "Gumroad Ebook", price_minor: 25000, currency: "PKR", file_url: "https://files.example.com/gumroad-ebook.pdf" },
    });
    check("digital product created (PKR)", prod.status === 201, `got ${prod.status}`);

    const pur = await req(`api/digital/${wsId}/purchases`, {
      method: "POST",
      jar: A.jar,
      csrf: A.csrf,
      body: { product_id: prod.json?.product?.id, buyer_email: "buyer@example.com", provider: "gumroad" },
    });
    check("Gumroad digital purchase created with hosted checkout", pur.status === 201 && pur.json?.checkout?.mode === "hosted", `got ${pur.status} ${JSON.stringify(pur.json)}`);
    check("digital checkout uses the digital permalink", String(pur.json?.checkout?.redirectUrl).includes("microbiz-test-digital"), JSON.stringify(pur.json?.checkout));

    const dRef = pur.json?.payment?.provider_txn_ref;
    const delivery = await req(`api/public/digital/${wsId}/${pur.json?.purchase?.id}?token=${pur.json?.purchase?.delivery_token}`);
    check("digital delivery locked before Gumroad Ping", delivery.status === 403, `got ${delivery.status}`);

    const dPing = await ping({ seller_id: SELLER, order_id: "GR-SALE-2", "url_params[payment_id]": dRef });
    check("Gumroad Ping confirms the digital sale", dPing.status === 200 && dPing.json?.purchase_delivered === true, `got ${dPing.status} ${JSON.stringify(dPing.json)}`);

    const unlocked = await req(`api/public/digital/${wsId}/${pur.json?.purchase?.id}?token=${pur.json?.purchase?.delivery_token}`);
    check("digital delivery unlocked after Gumroad Ping", unlocked.status === 200 && unlocked.json?.product?.file_url === "https://files.example.com/gumroad-ebook.pdf", `got ${unlocked.status}`);

    console.log("== Gumroad test: finished checks ==");
    printAndExit();
  } finally {
    kill();
  }
}

main().catch((err) => {
  console.error("TEST ERROR:", err instanceof Error ? err.stack : err);
  process.exit(1);
});
