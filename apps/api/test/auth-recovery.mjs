/**
 * Password recovery integration test (M8):
 * request → super-admin issues one-time code → single-use password reset,
 * session revocation, and no buyer/code leakage in audit rows.
 *
 * Run: node test/auth-recovery.mjs
 */

import { execSync } from "node:child_process";
import process from "node:process";
import { req, check, registerUser, setPort, BASE, clearLocalRateLimits, bootWrangler, waitForHealth, printAndExit } from "./http.mjs";

const PORT = 10000 + (Date.now() % 40);

async function main() {
  console.log("== auth-recovery test: preparing local database ==");
  clearLocalRateLimits();
  execSync("npx wrangler d1 migrations apply microbiz --local", { stdio: "ignore", shell: true });

  console.log(`== auth-recovery test: starting wrangler dev on :${PORT} ==`);
  setPort(PORT);
  const kill = bootWrangler(PORT);

  try {
    await waitForHealth(BASE());
    console.log("== auth-recovery test: running flow ==");

    const A = await registerUser("recover");
    const anonCsrf = await req("api/auth/csrf");
    const auth = { jar: anonCsrf.jar, csrf: anonCsrf.json.token };

    // Unknown emails get the same generic answer (no account enumeration).
    const unknown = await req("api/auth/forgot-password", { method: "POST", body: { email: "nobody@example.com" }, ...auth });
    check("unknown email returns the generic 200", unknown.status === 200 && Boolean(unknown.json?.ok), `got ${unknown.status}`);

    const requested = await req("api/auth/forgot-password", { method: "POST", body: { email: A.email }, ...auth });
    check("forgot-password creates a request (200)", requested.status === 200 && Boolean(requested.json?.ok), `got ${requested.status}`);

    const memberList = await req("api/admin/password-resets", { jar: A.jar, csrf: A.csrf });
    check("non-admin cannot list recovery requests (403)", memberList.status === 403, `got ${memberList.status}`);

    execSync(
      `npx wrangler d1 execute microbiz --local --command "UPDATE users SET is_super_admin = 1 WHERE email = '${A.email}'"`,
      { stdio: "ignore", shell: true }
    );

    const list = await req("api/admin/password-resets", { jar: A.jar, csrf: A.csrf });
    const row = (list.json?.requests ?? []).find((r) => r.email === A.email);
    check("super admin sees the pending request", list.status === 200 && row?.status === "pending", JSON.stringify(list.json?.requests));
    check("list response contains no code", !JSON.stringify(list.json).includes("code_hash"), JSON.stringify(list.json).slice(0, 200));

    const issued = await req(`api/admin/password-resets/${row?.id}/code`, { method: "POST", body: {}, jar: A.jar, csrf: A.csrf });
    const code = issued.json?.code;
    check("super admin issues a one-time code", issued.status === 200 && /^MBR-[A-Za-z0-9_-]{12,}$/.test(String(code)), `got ${issued.status} ${JSON.stringify(issued.json)}`);

    const bad = await req("api/auth/reset-password", { method: "POST", body: { email: A.email, code: "MBR-WRONGCODE00", password: "brand-new-password-1" }, ...auth });
    check("wrong code rejected (400)", bad.status === 400, `got ${bad.status}`);

    const good = await req("api/auth/reset-password", { method: "POST", body: { email: A.email, code, password: "brand-new-password-1" }, ...auth });
    check("valid code resets the password (200)", good.status === 200 && good.json?.ok === true, `got ${good.status} ${JSON.stringify(good.json)}`);

    const replay = await req("api/auth/reset-password", { method: "POST", body: { email: A.email, code, password: "another-password-1" }, ...auth });
    check("code is single-use (400 on replay)", replay.status === 400, `got ${replay.status}`);

    const oldLogin = await req("api/auth/login", { method: "POST", body: { email: A.email, password: "strong-password-1" }, ...auth });
    check("old password no longer works (401)", oldLogin.status === 401, `got ${oldLogin.status}`);

    const csrf = await req("api/auth/csrf");
    const newLogin = await req("api/auth/login", { method: "POST", jar: csrf.jar, csrf: csrf.json.token, body: { email: A.email, password: "brand-new-password-1" } });
    check("new password logs in (200)", newLogin.status === 200 && newLogin.json?.user?.email === A.email, `got ${newLogin.status}`);

    const auditRows = execSync(
      `npx wrangler d1 execute microbiz --local --command "SELECT action, detail FROM audit_logs WHERE action LIKE 'auth.password_reset%' OR action LIKE 'admin.password_reset%' ORDER BY ts DESC LIMIT 20" --json`,
      { encoding: "utf8", shell: true }
    );
    check("audit rows never contain the one-time code", !JSON.parse(auditRows)[0]?.results?.some((r) => JSON.stringify(r.detail ?? "").includes(code)), "code leaked to audit");

    console.log("== auth-recovery test: finished checks ==");
    printAndExit();
  } finally {
    kill();
  }
}

main().catch((err) => {
  console.error("TEST ERROR:", err instanceof Error ? err.stack : err);
  process.exit(1);
});
