import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { clickhouse } from "@/lib/clickhouse";
import { cachedJson } from "@/lib/http-cache";

function esc(s: string): string {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\u0000/g, "");
}
function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "cost.view");
  if (guard.denied) return guard.denied;

  const sp = request.nextUrl.searchParams;
  const date = sp.get("date") || "";
  const dimension = sp.get("dimension") || "all";
  const value = sp.get("value") || "";

  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return NextResponse.json({ error: "Invalid date" }, { status: 400 });
  }

  try {
    const [hourlyRes, assetRes, avgRes] = await Promise.all([
      clickhouse.query({
        query: `SELECT toStartOfHour(timestamp) AS hour_ts, sum(cost_usd) AS cost
          FROM eventscale.resource_cost
          WHERE toDate(timestamp) = '${esc(date)}'
            ${dimension === "region" && value ? `AND region = '${esc(value)}'` : ""}
          GROUP BY hour_ts ORDER BY hour_ts`,
        format: "JSONEachRow",
      }),
      clickhouse.query({
        query: `SELECT region, service, sum(cost_usd) AS cost
          FROM eventscale.resource_cost
          WHERE toDate(timestamp) = '${esc(date)}'
            ${dimension === "region" && value ? `AND region = '${esc(value)}'` : ""}
          GROUP BY region, service
          ORDER BY cost DESC
          LIMIT 20`,
        format: "JSONEachRow",
      }),
      clickhouse.query({
        query: `SELECT avg(daily_cost) AS avg_cost FROM (
          SELECT toDate(timestamp) AS d, sum(cost_usd) AS daily_cost
          FROM eventscale.resource_cost
          WHERE timestamp >= toDate('${esc(date)}') - INTERVAL 14 DAY
            AND timestamp < toDate('${esc(date)}')
          GROUP BY d
        )`,
        format: "JSONEachRow",
      }),
    ]);

    const hourlyRows = (await hourlyRes.json()) as Array<{ hour_ts: string; cost: string }>;
    const assetRows = (await assetRes.json()) as Array<{
      region: string; service: string; cost: string;
    }>;
    const avgRows = (await avgRes.json()) as Array<{ avg_cost: string }>;

    const avgBaseline = round2(Number(avgRows[0]?.avg_cost) || 0);
    const totalCost = round2(hourlyRows.reduce((s, r) => s + Number(r.cost), 0));

    return cachedJson({
      date,
      dimension,
      dimensionValue: value,
      total: totalCost,
      avgBaseline,
      incremental: round2(totalCost - avgBaseline),
      hourly: hourlyRows.map((r) => ({
        hour: String(r.hour_ts).slice(11, 16) || String(r.hour_ts).slice(0, 16),
        cost: round2(Number(r.cost)),
      })),
      topAssets: assetRows.map((r) => ({
        name: r.service,
        type: r.service,
        region: r.region,
        service: r.service,
        cost: round2(Number(r.cost)),
      })),
    }, 60);
  } catch (err) {
    console.error("[daily-avg/drilldown] failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
