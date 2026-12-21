import { NextRequest, NextResponse } from "next/server";
import { requireRole, auditLog } from "@/lib/guard";
import { getNrTrafficConfig, saveNrTrafficConfig, queryCustomerTraffic, DEFAULT_NR_TRAFFIC } from "@/lib/nrql-traffic";

// Admin-configurable NRQL used to discover customers (from endpoint names like
// "netflix/GetEntitlements") and aggregate their traffic for event mapping.

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "providers.view");
  if (guard.denied) return guard.denied;
  const cfg = await getNrTrafficConfig();
  return NextResponse.json({ ok: true, config: cfg, defaults: DEFAULT_NR_TRAFFIC });
}

export async function PUT(request: NextRequest) {
  const guard = await requireRole(request, "providers.create");
  if (guard.denied) return guard.denied;
  if (guard.role !== "admin") {
    return NextResponse.json({ ok: false, error: "Only admins can change the New Relic query" }, { status: 403 });
  }
  try {
    const body = await request.json();
    const query = String(body.query || "").trim();
    const customerRegex = String(body.customerRegex || "").trim();
    if (!query) return NextResponse.json({ ok: false, error: "query is required" }, { status: 400 });
    if (!/^(select|with)\b/i.test(query)) {
      return NextResponse.json({ ok: false, error: "Only SELECT/WITH NRQL queries are allowed" }, { status: 400 });
    }
    if (customerRegex) {
      try {
        new RegExp(customerRegex);
      } catch {
        return NextResponse.json({ ok: false, error: "customerRegex is not a valid regular expression" }, { status: 400 });
      }
    }
    await saveNrTrafficConfig({ query, customerRegex: customerRegex || DEFAULT_NR_TRAFFIC.customerRegex });
    await auditLog({
      actor: guard.role,
      role: guard.role,
      action: "newrelic.traffic_config",
      resource: "/api/newrelic/traffic-config",
      detail: "Updated New Relic customer traffic query",
      ip: request.headers.get("x-forwarded-for") || "",
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}

// Probe: run the current query over the last `hours` and list the discovered
// customers with their min/avg/max traffic.
export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "providers.view");
  if (guard.denied) return guard.denied;
  try {
    const body = await request.json().catch(() => ({}));
    const hours = Math.min(Math.max(Number(body.hours) || 24, 1), 720);
    const end = Date.now();
    const start = end - hours * 3600000;
    const res = await queryCustomerTraffic(start, end);
    return NextResponse.json({
      ok: res.ok,
      error: res.error,
      query: res.query,
      windowHours: hours,
      customers: res.customers,
    });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
