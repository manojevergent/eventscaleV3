import { NextRequest, NextResponse } from "next/server";
import { chSelect } from "@/lib/clickhouse";
import { cachedJson } from "@/lib/http-cache";
import { requireRole } from "@/lib/guard";

function round(n: number, digits = 2) {
  const f = Math.pow(10, digits);
  return Math.round(n * f) / f;
}

function label(t: unknown): string {
  const s = String(t ?? "");
  return s.length >= 16 ? s.slice(11, 16) : s;
}

const METRICS = {
  cost: { table: "resource_cost", col: "cost_usd" },
  requests: { table: "newrelic_metrics", col: "calls_per_minute" },
} as const;

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "read.metrics");
  if (guard.denied) return guard.denied;
  const metric = request.nextUrl.searchParams.get("metric") === "cost" ? "cost" : "requests";
  const period = request.nextUrl.searchParams.get("period") === "7d" ? "7d" : "1d";
  const points = period === "7d" ? 168 : 24;
  const spec = METRICS[metric];
  const lookback = points * 2;

  // Kick a background traffic sync when the New Relic ledger is empty/stale so
  // the API Traffic chart populates itself from live NRQL data.
  if (metric === "requests") {
    try {
      const { maybeAutoSyncTraffic } = await import("@/lib/nrql-traffic");
      void maybeAutoSyncTraffic(168);
    } catch {}
  }

  let rows: Array<{ time: string; v: string | number }> = [];
  try {
    rows = await chSelect<{ time: string; v: string | number }>(
      `SELECT toStartOfHour(timestamp) AS time, avg(${spec.col}) AS v
        FROM eventscale.${spec.table}
        WHERE timestamp >= now() - INTERVAL {hours:UInt32} HOUR
        GROUP BY time
        ORDER BY time`,
      { hours: lookback }
    );
  } catch (err) {
    console.error("[metrics] ClickHouse query failed (generic error)");
  }

  const byTime = new Map<string, number>();
  for (const r of rows) byTime.set(String(r.time), Number(r.v) || 0);

  const cutoff = Date.now() - points * 3600000;
  const current = rows.filter((r) => {
    const ms = new Date(String(r.time).replace(" ", "T") + "Z").getTime();
    return Number.isFinite(ms) && ms >= cutoff;
  });

  let series: { time: string; current: number; previous: number; change: number }[];
  if (current.length > 0) {
    series = current.map((r) => {
      const cur = Number(r.v) || 0;
      const t = new Date(String(r.time).replace(" ", "T") + "Z").getTime();
      const prevKey = new Date(t - points * 3600000).toISOString().slice(0, 19).replace("T", " ");
      const previous = byTime.get(prevKey) ?? byTime.get(String(r.time).replace(/:\d{2}:\d{2}$/, ":00:00")) ?? 0;
      return {
        time: label(r.time),
        current: round(cur),
        previous: round(previous),
        change: round(((cur - previous) / (previous || 1)) * 100),
      };
    });
  } else {
    series = [];
  }

  return cachedJson({ metric, period, series }, 15);
}
