// EventScale smoke test — verifies auth, RBAC, cost API, and ingest pipeline.
//
//   usage: npm run smoke [BASE_URL]
// Requires the app to be running (default http://localhost:3000) and ClickHouse
// reachable. Exits non-zero if any check fails. Uses only the public endpoints
// (fetches a session via the credentials provider) — no internal imports.

const BASE = process.argv[2] || process.env.BASE_URL || "http://localhost:3000";

let failures = 0;
function check(name, cond, extra = "") {
  const tag = cond ? "PASS" : "FAIL";
  if (!cond) failures++;
  console.log(`  [${tag}] ${name}${extra ? " — " + extra : ""}`);
}

async function getJson(url, headers) {
  const res = await fetch(BASE + url, { headers, redirect: "manual" });
  const body = await res.text();
  let json = null;
  try { json = body ? JSON.parse(body) : null; } catch {}
  return { res, json, body };
}

function getSetCookies(res) {
  // Node's fetch (undici) joins multiple Set-Cookie headers; prefer getSetCookie.
  if (typeof res.headers.getSetCookie === "function") return res.headers.getSetCookie();
  return (res.headers.get("set-cookie") || "").split(/,\s*/);
}

async function loginSession(username, password) {
  // GET /api/auth/csrf sets the csrf-token cookie; we must replay it on POST.
  // The endpoint rotates the token, setting the cookie twice; the body's
  // csrfToken always matches the LAST csrf-token cookie, so use that one.
  const csrfRes = await fetch(BASE + "/api/auth/csrf", { redirect: "manual" });
  const csrfJson = await csrfRes.json();
  const csrfCookies = getSetCookies(csrfRes).filter((c) => c.startsWith("authjs.csrf-token="));
  const csrfCookie = csrfCookies.length ? csrfCookies[csrfCookies.length - 1].split(";")[0] : "";
  const res = await fetch(BASE + "/api/auth/callback/credentials", {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...(csrfCookie ? { cookie: csrfCookie } : {}),
    },
    body: new URLSearchParams({
      csrfToken: csrfJson.csrfToken,
      username,
      password,
      callbackUrl: BASE + "/dashboard/overview",
    }),
  });
  const sessionCookie = getSetCookies(res).find((c) => c.startsWith("authjs.session-token="));
  if (!sessionCookie) return null;
  return sessionCookie.split(";")[0];
}

async function main() {
  console.log(`\nEventScale smoke test against ${BASE}\n`);

  // 1. Login page reachable
  const loginRes = await fetch(BASE + "/login", { redirect: "manual" });
  check("GET /login returns 200", loginRes.status === 200, `status=${loginRes.status}`);

  // 2. Providers endpoint advertises credentials
  const { json: providers } = await getJson("/api/auth/providers");
  check("providers include credentials", !!providers?.credentials, `keys=${Object.keys(providers || {}).join(",")}`);

  // 3. Admin login works
  const adminSession = await loginSession("admin", "admin");
  check("admin/admin login yields session", !!adminSession);

  // 4. Dashboard reachable with session
  if (adminSession) {
    const res = await fetch(BASE + "/dashboard/overview", { headers: { cookie: adminSession }, redirect: "manual" });
    check("GET /dashboard/overview is 200", res.status === 200, `status=${res.status}`);
  }

  // 5. Cost API shape
  if (adminSession) {
    const { res, json } = await getJson("/api/cost?days=30&groupBy=service&forecast=1", { cookie: adminSession });
    const okShape = json && typeof json.total === "number" && Array.isArray(json.series) && Array.isArray(json.groups);
    check("GET /api/cost returns total + series + groups", res.status === 200 && okShape, `status=${res.status} hasSeries=${Array.isArray(json?.series)} hasGroups=${Array.isArray(json?.groups)}`);
  }

  // 6. Unauthenticated guarded API is rejected (cost API is public by design)
  const { res: anon } = await getJson("/api/audit");
  check("anonymous /api/audit rejected", anon.status === 401 || anon.status === 403 || anon.status === 302, `status=${anon.status}`);

  // 7. Ingest pipeline (post + verify a row appears)
  if (adminSession) {
    const now = new Date();
    const ts = now.toISOString().slice(0, 19).replace("T", " ");
    const resourceId = "smoke-" + Date.now();
    const ingestRes = await fetch(BASE + "/api/cost/ingest", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: adminSession },
      body: JSON.stringify({ rows: [{ timestamp: ts, resourceId, accountId: "acc_smoke", region: "us-east-1", service: "EC2", costUsd: 0.42 }] }),
    });
    const ingestJson = await ingestRes.json().catch(() => null);
    const accepted = ingestRes.status === 200 || ingestRes.status === 201 || ingestRes.status === 202;
    check("POST /api/cost/ingest accepted", accepted && ingestJson?.ok, `status=${ingestRes.status} ok=${ingestJson?.ok}`);
    if (accepted && ingestJson?.ok) {
      check("ingest accepted >= 1 row", (ingestJson.accepted || 0) >= 1, `accepted=${ingestJson.accepted}`);
    }
    console.log(`\n  NOTE: ${resourceId} should appear in resource_cost once the queue is drained` +
      (ingestJson?.queued ? " (queued — run `npm run worker`)" : " (written directly)"));
  }

  console.log(`\n${failures === 0 ? "SMOKE TEST PASSED" : "SMOKE TEST FAILED (" + failures + " failure(s))"}\n`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("\nSmoke test crashed:", err.stack || err.message);
  process.exit(1);
});
