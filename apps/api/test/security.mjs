/**
 * M8 integration test: security invariants.
 *
 * Checks secure headers, CSRF, auth/membership isolation, super-admin gates,
 * webhook fail-closed behavior, deny-by-default plan limits, audit hygiene and
 * basic injection handling. Boots a real worker like the other suites.
 *
 * Run: node test/security.mjs
 */

import { execSync } from "node:child_process";
import process from "node:process";
import { req, check, registerUser, setPort, BASE, clearLocalRateLimits, bootWrangler, waitForHealth, printAndExit } from "./http.mjs";

const PORT = 9900 + (Date.now() % 40);

async function main() {
  console.log("== M8 security test: preparing local database ==");
  clearLocalRateLimits();
  execSync("npx wrangler d1 migrations apply microbiz --local", { stdio: "ignore", shell: true });

  console.log(`== M8 security test: starting wrangler dev on :${PORT} ==`);
  setPort(PORT);
  const kill = bootWrangler(PORT);

  try {
    await waitForHealth(BASE());
    console.log("== M8 security test: running checks ==");

    // ---- secure response headers -------------------------------------------------
    const health = await fetch(`${BASE()}/api/health`);
    const csp = health.headers.get("content-security-policy") ?? "";
    check("health endpoint responds", health.status === 200);
    check("CSP restricts scripts to self", csp.includes("script-src") && csp.includes("'self'"), csp);
    check("referrer policy is strict-origin", (health.headers.get("referrer-policy") ?? "").includes("strict-origin"));
    check("X-Content-Type-Options nosniff", health.headers.get("x-content-type-options") === "nosniff");
    check("frame ancestors denied", Boolean(health.headers.get("x-frame-options")) || csp.includes("frame-ancestors"));

    // ---- CSRF double submit ------------------------------------------------------
    const csrfRes = await req("api/auth/csrf");
    const noToken = await req("api/auth/register", {
      method: "POST",
      body: { email: "csrf@example.com", password: "strong-password-1", name: "CSRF" },
    });
    check("mutating request without CSRF token is rejected (403)", noToken.status === 403, `got ${noToken.status}`);

    const A = await registerUser("m8");
    const B = await registerUser("m8other");
    const wsA = A.workspace.id;

    // ---- auth gates --------------------------------------------------------------
    for (const path of [
      "api/referrals/me",
      "api/commissions/me",
      `api/apps/workspace/${wsA}`,
      `api/digital/${wsA}`,
      `api/leadmarket/${wsA}/listings`,
    ]) {
      const res = await req(path);
      check(`${path} requires auth (401)`, res.status === 401, `got ${res.status}`);
    }
    for (const path of ["api/admin/analytics", "api/admin/commissions"]) {
      const res = await req(path);
      check(`${path} denies anonymous (401/403)`, [401, 403].includes(res.status), `got ${res.status}`);
    }

    // ---- workspace member isolation ----------------------------------------------
    const crossApps = await req(`api/apps/workspace/${wsA}`, { jar: B.jar, csrf: B.csrf });
    check("non-member cannot list another workspace's apps (403)", crossApps.status === 403, `got ${crossApps.status}`);
    const crossDigital = await req(`api/digital/${wsA}`, { jar: B.jar, csrf: B.csrf });
    check("non-member cannot list another workspace's products (403)", crossDigital.status === 403, `got ${crossDigital.status}`);
    const crossMarket = await req(`api/leadmarket/${wsA}/my-leads`, { jar: B.jar, csrf: B.csrf });
    check("non-member cannot list another workspace's leads (403)", crossMarket.status === 403, `got ${crossMarket.status}`);

    // ---- super-admin gate ---------------------------------------------------------
    const memberAnalytics = await req("api/admin/analytics", { jar: B.jar, csrf: B.csrf });
    check("member cannot read super-admin analytics (403)", memberAnalytics.status === 403, `got ${memberAnalytics.status}`);
    const memberCommission = await req("api/admin/commissions", { jar: A.jar, csrf: A.csrf });
    check("non-super-admin cannot list commissions (403)", memberCommission.status === 403, `got ${memberCommission.status}`);

    // ---- webhooks fail closed ------------------------------------------------------
    const unsigned = await fetch(`${BASE()}/api/webhooks/gumroad`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "seller_id=intruder&order_id=ORD-X",
    });
    check("unsigned Gumroad Ping rejected (401)", unsigned.status === 401, `got ${unsigned.status}`);
    const legacy = await fetch(`${BASE()}/api/webhooks/safepay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event: "payment.succeeded" }),
    });
    check("removed Safepay webhook path is gone (404)", legacy.status === 404, `got ${legacy.status}`);
    const badBody = "seller_id=intruder&order_id=ORD-1";
    const key = await crypto.subtle.importKey(
      "raw", new TextEncoder().encode("test-gumroad-webhook-secret"),
      { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
    );
    const sig = Array.from(
      new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(badBody))),
      (b) => b.toString(16).padStart(2, "0")
    ).join("");
    const badGumroad = await fetch(`${BASE()}/api/webhooks/gumroad`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Gumroad-Signature": sig },
      body: badBody,
    });
    check("Gumroad Ping with wrong seller rejected (401)", badGumroad.status === 401, `got ${badGumroad.status}`);

    // ---- deny-by-default entitlements ---------------------------------------------
    const launcher = await req(`api/apps/workspace/${wsA}`, { jar: A.jar, csrf: A.csrf });
    const apps = launcher.json?.apps ?? [];
    check("app launcher returns the full registry", apps.length >= 9, `got ${apps.length}`);
    check(
      "every enabled app has an explicit plan feature key",
      apps.filter((a) => a.enabled).every((a) => typeof a.usage?.feature_key === "string" && a.usage.feature_key.includes(".")),
      JSON.stringify(apps.filter((a) => a.enabled).map((a) => [a.id, a.usage?.feature_key]))
    );

    // ---- injection / malformed input ----------------------------------------------
    const injected = await req("api/apps/workspace/'%20OR%201=1--", { jar: A.jar, csrf: A.csrf });
    check("SQL-ish workspace id does not bypass access (403/404)", [403, 404].includes(injected.status), `got ${injected.status}`);
    const badJson = await req("api/auth/register", { method: "POST", body: undefined, jar: csrfRes.jar, csrf: csrfRes.json.token });
    check("empty registration body fails cleanly (400/422)", [400, 422].includes(badJson.status), `got ${badJson.status}`);

    // ---- audit hygiene -------------------------------------------------------------
    const audit = execSync(
      `npx wrangler d1 execute microbiz --local --command "SELECT action, detail FROM audit_logs ORDER BY ts DESC LIMIT 100" --json`,
      { encoding: "utf8", shell: true }
    );
    const rows = JSON.parse(audit)[0]?.results ?? [];
    const leaked = rows.filter((r) => /password_hash|password|csrf|api_key/i.test(String(r.detail ?? "")));
    check("recent audit details contain no secrets", leaked.length === 0, JSON.stringify(leaked).slice(0, 200));

    console.log("== M8 security test: finished checks ==");
    printAndExit();
  } finally {
    kill();
  }
}

main().catch((err) => {
  console.error("TEST ERROR:", err instanceof Error ? err.stack : err);
  process.exit(1);
});
