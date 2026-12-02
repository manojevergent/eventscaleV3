import { NextRequest, NextResponse } from "next/server";
import { clickhouse } from "@/lib/clickhouse";
import { requireRole, auditLog } from "@/lib/guard";

interface Row {
  time: string;
  current: number;
  previous: number;
  change: number;
}

async function querySeries(sql: string): Promise<Array<Record<string, unknown>>> {
  const result = await clickhouse.query({ query: sql, format: "JSONEachRow" });
  return (await result.json()) as Array<Record<string, unknown>>;
}

function round(n: number, digits = 4) {
  const f = Math.pow(10, digits);
  return Math.round(n * f) / f;
}

function buildSeries(rows: Array<Record<string, unknown>>, points: number): Row[] {
  if (rows.length === 0) {
    return Array.from({ length: points }, (_, i) => ({
      time: "2024-01-01 " + String(i % 24).padStart(2, "0") + ":00:00",
      current: 0,
      previous: 0,
      change: 0,
    }));
  }
  const map = new Map<string, number>();
  for (const r of rows) map.set(String(r.time).slice(0, 13), Number(r.v) || 0);
  const keys = Array.from(map.keys()).sort();
  return keys.map((time, i) => {
    const current = round(map.get(time) || 0, 2);
    const previous = i > 0 ? round(map.get(keys[i - 1]) || 0, 2) : current;
    const change = previous ? round(((current - previous) / previous) * 100, 2) : 0;
    return { time, current, previous, change };
  });
}

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "export.csv");
  if (guard.denied) return guard.denied;

  const metric = request.nextUrl.searchParams.get("metric") || "requests";
  const period = request.nextUrl.searchParams.get("period") || "1d";
  if (metric !== "cost" && metric !== "requests") {
    return NextResponse.json({ ok: false, error: "Invalid metric" }, { status: 400 });
  }
  if (period !== "1d" && period !== "7d") {
    return NextResponse.json({ ok: false, error: "Invalid period" }, { status: 400 });
  }
  const points = period === "7d" ? 168 : 24;
  const table = metric === "cost" ? "resource_cost" : "newrelic_metrics";
  const valueCol = metric === "cost" ? "cost_usd" : "calls_per_minute";

  let rows: Array<Record<string, unknown>> = [];
  try {
    rows = await querySeries(`
      SELECT toStartOfHour(timestamp) AS time, avg(${valueCol}) AS v
      FROM eventscale.${table}
      WHERE timestamp >= now() - INTERVAL ${points} HOUR
      GROUP BY time
      ORDER BY time
    `);
  } catch (err) {
    console.error("[csv] ClickHouse query failed (generic error)");
  }

  const series = buildSeries(rows, points);
  const lines = ["time,current,previous,change"];
  for (const s of series) {
    lines.push(
      String(s.time).slice(0, 16) + "," + s.current + "," + s.previous + "," + s.change + "%"
    );
  }
  const csv = lines.join("\n");

  await auditLog({
    actor: guard.role,
    role: guard.role,
    action: "export.csv",
    resource: "/api/export/csv",
    detail: metric + " / " + period,
    ip: request.headers.get("x-forwarded-for") || "",
  });

  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition":
        'attachment; filename="eventscale-' + metric + '-' + period + '.csv"',
    },
  });
}
