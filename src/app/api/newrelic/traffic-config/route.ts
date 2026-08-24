import { NextRequest, NextResponse } from "next/server";
import { requireRole, auditLog } from "@/lib/guard";
import {
  getNrTrafficConfig,
  saveNrTrafficConfig,
  queryCustomerTraffic,
  buildCustomerTokenIndex,
  resolveCustomer,
  buildResolutionContext,
  DEFAULT_NR_TRAFFIC,
  type MergeRule,
  type HostMapping,
} from "@/lib/nrql-traffic";

// Admin-configurable New Relic traffic ingestion:
//  - NRQL query (FACET request.uri, request.headers.host, appName)
//  - customer merge rules (sonyv2 → sony)
//  - host → customer mappings (rest-prod-sony.evergent.com → Sony)
//  - ignored tokens (ra, ide, api, …)

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "providers.view");
  if (guard.denied) return guard.denied;
  const cfg = await getNrTrafficConfig();
  const index = await buildCustomerTokenIndex();
  return NextResponse.json({
    ok: true,
    config: cfg,
    defaults: DEFAULT_NR_TRAFFIC,
    knownCustomers: index.customers.map((c) => ({ name: c.name, aliases: c.aliases })),
  });
}

export async function PUT(request: NextRequest) {
  const guard = await requireRole(request, "providers.create");
  if (guard.denied) return guard.denied;
  if (guard.role !== "admin") {
    return NextResponse.json({ ok: false, error: "Only admins can change the New Relic traffic config" }, { status: 403 });
  }
  try {
    const body = await request.json();
    const query = String(body.query || "").trim();
    if (!query) return NextResponse.json({ ok: false, error: "query is required" }, { status: 400 });
    if (!/^(select|with)\b/i.test(query)) {
      return NextResponse.json({ ok: false, error: "Only SELECT/WITH NRQL queries are allowed" }, { status: 400 });
    }
    const customerRegex = String(body.customerRegex || "").trim();
    if (customerRegex) {
      try {
        new RegExp(customerRegex);
      } catch {
        return NextResponse.json({ ok: false, error: "customerRegex is not a valid regular expression" }, { status: 400 });
      }
    }

    const mergeRules: MergeRule[] = Array.isArray(body.mergeRules)
      ? body.mergeRules
          .map((r: { from?: unknown; to?: unknown }) => ({ from: String(r.from || "").trim(), to: String(r.to || "").trim() }))
          .filter((r: MergeRule) => r.from && r.to)
      : [];
    const hostMappings: HostMapping[] = Array.isArray(body.hostMappings)
      ? body.hostMappings
          .map((h: { pattern?: unknown; customer?: unknown }) => ({ pattern: String(h.pattern || "").trim(), customer: String(h.customer || "").trim() }))
          .filter((h: HostMapping) => h.pattern && h.customer)
      : [];
    const ignoredTokens: string[] = Array.isArray(body.ignoredTokens)
      ? body.ignoredTokens.map((t: unknown) => String(t || "").trim().toLowerCase()).filter(Boolean)
      : DEFAULT_NR_TRAFFIC.ignoredTokens;

    await saveNrTrafficConfig({ query, customerRegex, mergeRules, hostMappings, ignoredTokens });
    await auditLog({
      actor: guard.role,
      role: guard.role,
      action: "newrelic.traffic_config",
      resource: "/api/newrelic/traffic-config",
      detail: `Updated traffic config (merge rules: ${mergeRules.length}, host mappings: ${hostMappings.length})`,
      ip: request.headers.get("x-forwarded-for") || "",
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}

// Probe: run the configured query over the last `hours`, resolve customers and
// return matched traffic + ignored samples with reasons (diagnostics).
export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "providers.view");
  if (guard.denied) return guard.denied;
  try {
    const body = await request.json().catch(() => ({}));
    const hours = Math.min(Math.max(Number(body.hours) || 24, 1), 720);
    const end = Date.now();
    const start = end - hours * 3600000;
    const res = await queryCustomerTraffic(start, end, { includeDiagnostics: true });
    return NextResponse.json({
      ok: res.ok,
      error: res.error,
      query: res.query,
      windowHours: hours,
      customers: res.customers,
      unmatched: res.unmatched.slice(0, 100),
      totalRequests: res.totalRequests,
      matchedRequests: res.matchedRequests,
    });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}

// Dry-run the parsing pipeline against pasted sample rows (no New Relic call):
// body: { rows: [{ uri, host, appName }] } — useful for testing merge rules
// and host mappings before saving.
export async function PATCH(request: NextRequest) {
  const guard = await requireRole(request, "providers.view");
  if (guard.denied) return guard.denied;
  try {
    const body = await request.json().catch(() => ({}));
    const rows = Array.isArray(body.rows) ? body.rows.slice(0, 500) : [];
    const cfg = await getNrTrafficConfig();
    const ctx = await buildResolutionContext(cfg);
    const results = rows.map((r: { uri?: unknown; host?: unknown; appName?: unknown }) => {
      const uri = String(r.uri || "");
      const host = String(r.host || "");
      const appName = String(r.appName || "");
      const resolution = resolveCustomer(uri, host, appName, ctx, cfg.customerRegex || undefined);
      return { uri, host, appName, customer: resolution.customer, via: resolution.via, reason: resolution.reason };
    });
    const matched = results.filter((r: { customer: string | null }) => r.customer).length;
    return NextResponse.json({ ok: true, results, matched, total: results.length });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
