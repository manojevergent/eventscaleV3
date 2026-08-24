import { NextRequest, NextResponse } from "next/server";
import { requireRole, auditLog } from "@/lib/guard";
import { syncTrafficToClickhouse } from "@/lib/nrql-traffic";

// POST /api/newrelic/sync-traffic
// Runs the configured NRQL (TIMESERIES 1 hour), parses customers through the
// traffic pipeline (URI → aliases → merge rules → host → appName) and persists
// the result into eventscale.newrelic_metrics. This is what feeds the API
// Traffic chart and Unit Economics call counts with real New Relic data.
export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "providers.create");
  if (guard.denied) return guard.denied;

  try {
    const body = await request.json().catch(() => ({}));
    const hours = Math.min(Math.max(Number(body.hours) || 168, 1), 720);
    const result = await syncTrafficToClickhouse(hours);
    await auditLog({
      actor: guard.role,
      role: guard.role,
      action: "newrelic.sync_traffic",
      resource: "/api/newrelic/sync-traffic",
      detail: `Synced ${result.rowsWritten} traffic rows (${result.customersWritten} customers) for the last ${hours}h`,
      ip: request.headers.get("x-forwarded-for") || "",
    });
    return NextResponse.json({ ok: result.ok, ...result });
  } catch (err) {
    console.error("[api/newrelic/sync-traffic] failed:", err);
    return NextResponse.json({ ok: false, error: String(err), rowsWritten: 0, customersWritten: 0, ignoredRows: 0, windowHours: 0 }, { status: 500 });
  }
}

// GET: current sync state — how much traffic data exists in ClickHouse.
export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "providers.view");
  if (guard.denied) return guard.denied;
  try {
    const { chSelect } = await import("@/lib/clickhouse");
    const rows = await chSelect<{ c: string; custs: string; lo: string; hi: string; newest: string }>(
      `SELECT count() AS c, uniqExact(customer_name) AS custs,
              min(timestamp) AS lo, max(timestamp) AS hi,
              dateDiff('minute', max(timestamp), now()) AS newest
       FROM eventscale.newrelic_metrics`
    );
    const r = rows[0];
    return NextResponse.json({
      ok: true,
      rows: Number(r?.c) || 0,
      customers: Number(r?.custs) || 0,
      oldest: r?.lo || null,
      newest: r?.hi || null,
      minutesBehindNow: Number(r?.newest) || 0,
    });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
