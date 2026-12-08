/**
 * Production preflight — checks a deployed MicroBiz stack without credentials.
 * Usage: BASE_URL=https://microbizos.vercel.app node scripts/preflight.mjs
 * Exits non-zero if any check fails.
 */

const base = (process.env.BASE_URL ?? "https://microbizos.vercel.app").replace(/\/$/, "");
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok), detail });
}

async function main() {
  const health = await fetch(`${base}/api/health`).then((r) => r.json().catch(() => null));
  check("health status ok", health?.status === "ok", JSON.stringify(health));

  const ready = await fetch(`${base}/api/ready`).then((r) => r.json().catch(() => null));
  check("D1 ready", ready?.status === "ready" && ready?.database === "ok", JSON.stringify(ready));

  const csrf = await fetch(`${base}/api/auth/csrf`).then((r) => r.json().catch(() => null));
  check("CSRF token issued", typeof csrf?.token === "string" && csrf.token.length > 0);

  const apps = await fetch(`${base}/api/apps`).then((r) => r.json().catch(() => null));
  const ids = (apps?.apps ?? []).map((a) => a.id);
  const expected = [
    "whatsapp-crm", "qr-menu", "invoices", "appointments", "cv-generator",
    "pdf-tools", "digital-downloads", "lead-marketplace", "referrals",
  ];
  check("all nine apps registered", expected.every((id) => ids.includes(id)), ids.join(", "));

  const ping = await fetch(`${base}/api/webhooks/gumroad`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "seller_id=preflight-intruder&order_id=ORD-1",
  });
  check("Gumroad Ping fails closed (401)", ping.status === 401, `got ${ping.status}`);

  const spa = await fetch(base);
  check("SPA serves 200", spa.status === 200, `got ${spa.status}`);

  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.ok ? "" : `  ${r.detail}`}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(failed === 0 ? "\nPREFLIGHT PASSED" : `\n${failed} PREFLIGHT CHECK(S) FAILED`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("PREFLIGHT ERROR:", err instanceof Error ? err.stack : err);
  process.exit(1);
});
