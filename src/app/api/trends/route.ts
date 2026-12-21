import { NextRequest, NextResponse } from "next/server";
import { buildCostDashboard } from "@/lib/cost-engine";
import { getCustomerDetail } from "@/lib/customers";

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const days = Number(sp.get("days") || 30);

    const [cost, costs, traffic] = await Promise.all([
      buildCostDashboard({ days, granularity: "daily", metric: "amortized", groupBy: "service", forecast: true }),
      clickhouseSum(),
      customerTraffic(),
    ]);

    const anomalies = detectAnomalies(costs.map((c) => c.cost));

    const actualSeries = cost.series.filter((p) => p.forecast == null);
    const growth =
      actualSeries.length >= 2
        ? actualSeries[actualSeries.length - 1].total - actualSeries[actualSeries.length - 2].total
        : 0;

    return NextResponse.json({
      generatedAt: new Date().toISOString(),
      horizonDays: days,
      cost,
      growth,
      anomalies,
      costs,
      traffic,
      forecast: cost.series.filter((p) => p.forecast != null).map((p) => ({ time: p.time, current: p.forecast })),
    });
  } catch (err) {
    console.error("[trends] failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

function detectAnomalies(series: number[]): Array<{ date: string; cost: number; deviationPct: number; direction: "up" | "down" }> {
  const out: Array<{ date: string; cost: number; deviationPct: number; direction: "up" | "down" }> = [];
  if (series.length < 4) return out;
  const mean = series.reduce((a, b) => a + b, 0) / series.length;
  const sd = Math.sqrt(series.reduce((a, b) => a + (b - mean) ** 2, 0) / series.length);
  if (!sd) return out;
  series.forEach((v, i) => {
    const dev = (v - mean) / sd;
    if (Math.abs(dev) > 1.8) {
      out.push({
        date: new Date(Date.now() - (series.length - 1 - i) * 86400000).toISOString().slice(0, 10),
        cost: Math.round(v * 100) / 100,
        deviationPct: Math.round(dev * 100) / 100,
        direction: dev > 0 ? "up" : "down",
      });
    }
  });
  return out;
}

async function clickhouseSum() {
  try {
    const { clickhouse } = await import("@/lib/clickhouse");
    const result = await clickhouse.query({
      query: `SELECT toStartOfDay(timestamp) AS day, sum(cost_usd) AS cost
        FROM eventscale.resource_cost
        WHERE timestamp >= now() - INTERVAL 30 DAY
        GROUP BY day ORDER BY day`,
      format: "JSONEachRow",
    });
    const rows = (await result.json()) as Array<{ day: string; cost: string }>;
    if (rows.length > 0) {
      return rows.map((row) => ({
        date: row.day,
        cost: Math.round(Number(row.cost) * 100) / 100,
        provider: "all",
      }));
    }
  } catch {
    /* no data */
  }
  return [];
}

async function customerTraffic() {
  try {
    const { clickhouse } = await import("@/lib/clickhouse");
    const result = await clickhouse.query({
      query: `SELECT customer_name,
          round(avg(cpm), 2) AS avg_cpm,
          round(sum(cpm * dur) / nullIf(sum(cpm), 0), 2) AS avg_dur
        FROM (
          SELECT timestamp, customer_name,
            sum(calls_per_minute) AS cpm,
            avg(avg_duration_ms) AS dur
          FROM eventscale.newrelic_metrics
          WHERE timestamp >= (SELECT max(timestamp) FROM eventscale.newrelic_metrics) - INTERVAL 30 DAY
          GROUP BY timestamp, customer_name
        )
        GROUP BY customer_name
        ORDER BY avg_cpm DESC`,
      format: "JSONEachRow",
    });
    const data = (await result.json()) as Array<{ customer_name: string; avg_cpm: string; avg_dur: string }>;
    if (data.length > 0) {
      return data.map((r) => ({
        customer: r.customer_name,
        callsPerMin: Math.round(Number(r.avg_cpm)),
        latencyMs: Math.round(Number(r.avg_dur) * 100) / 100,
      }));
    }
  } catch {
    /* fall back */
  }
  const names = ["Acme Corp", "Globex", "Initech", "Umbrella", "Wayne Enterprises"];
  const details = await Promise.all(names.map((n) => getCustomerDetail(n)));
  return names.map((n, i) => ({
    customer: n,
    callsPerMin: details[i].stats.callsPerMin,
    latencyMs: details[i].stats.avgLatencyMs,
  }));
}
