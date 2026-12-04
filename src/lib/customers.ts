import { clickhouse } from "@/lib/clickhouse";
import { seeded } from "@/lib/mock";
import { isMockEnabled } from "@/lib/mock-mode";

export const CUSTOMERS = [
  { name: "Dazn", region: "eu-central-1", plan: "Enterprise" },
  { name: "Astro", region: "ap-southeast-1", plan: "Enterprise" },
  { name: "Sony", region: "ap-south-1", plan: "Enterprise" },
  { name: "GLOBAL IE", region: "eu-west-1", plan: "Business" },
  { name: "GLOBAL NV", region: "us-east-1", plan: "Business" },
  { name: "DTV", region: "us-east-1", plan: "Business" },
  { name: "SimpleTv", region: "us-east-1", plan: "Pro" },
  { name: "NBA", region: "us-east-1", plan: "Enterprise" },
  { name: "Aha", region: "ap-south-1", plan: "Pro" },
  { name: "Britbox", region: "us-west-1", plan: "Business" },
];

export interface CustomerStats {
  name: string;
  region: string;
  plan: string;
  calls30d: number;
  callsPerMin: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
  errorRatePct: number;
  apdex: number;
  costMonth: number;
  trendPct: number;
  health: "healthy" | "degraded" | "critical";
}

export async function listCustomerStats(): Promise<CustomerStats[]> {
  try {
    // 1. Fetch real customers and their mapped regions / asset footprint from ClickHouse
    const custResult = await clickhouse.query({
      query: `SELECT 
          c.id AS id,
          c.name AS name,
          any(a.region) AS region,
          count(DISTINCT a.id) AS asset_count,
          sum(a.est_monthly_cost * l.share) AS est_monthly_cost
        FROM eventscale.customers c FINAL
        LEFT JOIN eventscale.customer_asset_links l FINAL ON c.id = l.customer_id AND l.unlinked = 0
        LEFT JOIN eventscale.infra_assets a FINAL ON l.asset_id = a.id
        WHERE c.name != ''
        GROUP BY c.id, c.name
        ORDER BY est_monthly_cost DESC, name ASC`,
      format: "JSONEachRow",
    });
    const custRows = (await custResult.json()) as Array<{
      id: string;
      name: string;
      region: string;
      asset_count: string;
      est_monthly_cost: string;
    }>;

    // 2. Fetch traffic metrics from newrelic_metrics if present
    const metricsResult = await clickhouse.query({
      query: `SELECT customer_name,
          any(region) AS region,
          sum(calls_per_minute) AS cpm,
          avg(avg_duration_ms) AS dur,
          sum(error_count) AS errs
        FROM eventscale.newrelic_metrics
        WHERE timestamp >= now() - INTERVAL 30 DAY
        GROUP BY customer_name
        ORDER BY cpm DESC`,
      format: "JSONEachRow",
    });
    const metricRows = (await metricsResult.json()) as Array<{
      customer_name: string;
      region: string;
      cpm: string;
      dur: string;
      errs: string;
    }>;
    const metricMap = new Map(metricRows.map((m) => [m.customer_name.toLowerCase(), m]));

    if (custRows.length > 0) {
      return custRows.map((r) => {
        const m = metricMap.get(r.name.toLowerCase());
        const cpm = m ? Number(m.cpm) : 0;
        const calls30d = cpm * 5 * (30 / 7);
        const avgLatencyMs = m ? Math.round(Number(m.dur) * 100) / 100 : 0;
        const errs = m ? Number(m.errs) : 0;
        const errorRatePct = cpm > 0 ? Math.round((errs / Math.max(1, cpm * 5)) * 100000) / 1000 : 0;
        const costMonth = Math.round(Number(r.est_monthly_cost) || 0);

        return {
          name: r.name,
          region: r.region || "us-east-1",
          plan: costMonth > 3000 ? "Enterprise" : costMonth > 500 ? "Business" : "Pro",
          calls30d: Math.round(calls30d),
          callsPerMin: Math.round(calls30d / 43200),
          avgLatencyMs,
          p95LatencyMs: Math.round(avgLatencyMs * 1.8),
          errorRatePct,
          apdex: avgLatencyMs > 0 ? Math.max(0.4, Math.min(1, 1 - avgLatencyMs / 1200)) : 1.0,
          costMonth,
          trendPct: 0,
          health: errorRatePct > 1.5 ? "critical" : avgLatencyMs > 400 ? "degraded" : "healthy",
        } as CustomerStats;
      });
    }
  } catch (err) {
    console.error("[customers] live list failed:", err);
  }

  return CUSTOMERS.map((c) => buildCustomer(c.name, c.region, c.plan));
}

export async function getCustomerDetail(name: string) {
  let customerName = name;
  let region = "us-east-1";
  let plan = "Business";
  let costMonth = 0;

  try {
    const custResult = await clickhouse.query({
      query: `SELECT 
          c.name AS name,
          any(a.region) AS region,
          sum(a.est_monthly_cost * l.share) AS est_monthly_cost
        FROM eventscale.customers c FINAL
        LEFT JOIN eventscale.customer_asset_links l FINAL ON c.id = l.customer_id AND l.unlinked = 0
        LEFT JOIN eventscale.infra_assets a FINAL ON l.asset_id = a.id
        WHERE lower(c.name) = '${esc(name.toLowerCase())}'
        GROUP BY c.name
        LIMIT 1`,
      format: "JSONEachRow",
    });
    const rows = (await custResult.json()) as Array<{ name: string; region: string; est_monthly_cost: string }>;
    if (rows.length > 0) {
      customerName = rows[0].name;
      region = rows[0].region || "us-east-1";
      costMonth = Math.round(Number(rows[0].est_monthly_cost) || 0);
      plan = costMonth > 3000 ? "Enterprise" : costMonth > 500 ? "Business" : "Pro";
    }
  } catch {}

  const stats = buildCustomer(customerName, region, plan);
  stats.costMonth = costMonth;

  let traffic: Array<{ time: string; callsPerMin: number; latencyMs: number; errorRate: number }> = [];
  try {
    const result = await clickhouse.query({
      query: `SELECT toStartOfHour(timestamp) AS hour,
          avg(calls_per_minute) AS cpm,
          avg(avg_duration_ms) AS dur,
          sum(error_count) AS errs
        FROM eventscale.newrelic_metrics
        WHERE lower(customer_name) = '${esc(name.toLowerCase())}' AND timestamp >= now() - INTERVAL 7 DAY
        GROUP BY hour ORDER BY hour`,
      format: "JSONEachRow",
    });
    const rows = (await result.json()) as Array<{ hour: string; cpm: string; dur: string; errs: string }>;
    if (rows.length > 0) {
      traffic = rows.map((r) => {
        const cpm = Number(r.cpm);
        const errs = Number(r.errs);
        return {
          time: r.hour,
          callsPerMin: Math.round(cpm),
          latencyMs: Math.round(Number(r.dur) * 100) / 100,
          errorRate: Math.round((errs / Math.max(1, cpm * 60)) * 100000) / 1000,
        };
      });
    } else {
      traffic = isMockEnabled() ? generateTraffic(name) : [];
    }
  } catch {
    traffic = isMockEnabled() ? generateTraffic(name) : [];
  }

  return {
    name: customerName,
    region,
    plan,
    stats,
    traffic,
    costTrend: [],
    transactions: [],
    regions: [{ region, share: 100, callsPerMin: stats.callsPerMin }],
  };
}

export function buildCustomer(name: string, region: string, plan: string): CustomerStats {
  if (!isMockEnabled()) {
    return {
      name,
      region,
      plan,
      calls30d: 0,
      callsPerMin: 0,
      avgLatencyMs: 0,
      p95LatencyMs: 0,
      errorRatePct: 0,
      apdex: 0,
      costMonth: 0,
      trendPct: 0,
      health: "healthy",
    };
  }
  const rnd = seeded(name + ":stats");
  const base = rnd.float(300, 1600);
  const callsPerMin = Math.round(base);
  const calls30d = Math.round(base * 43200);
  const latency = Math.round(rnd.float(45, 420) * 100) / 100;
  const errRate = Math.round(rnd.float(0.1, 2.2) * 100) / 100;
  return {
    name,
    region,
    plan,
    calls30d,
    callsPerMin,
    avgLatencyMs: latency,
    p95LatencyMs: Math.round(latency * rnd.float(1.6, 2.1)),
    errorRatePct: errRate,
    apdex: Math.round(Math.max(0.5, Math.min(1, 1 - latency / 900)) * 100) / 100,
    costMonth: Math.round(rnd.float(900, 16000)),
    trendPct: Math.round(rnd.float(-8, 24) * 10) / 10,
    health: errRate > 1.5 ? "critical" : latency > 400 ? "degraded" : "healthy",
  };
}

export function generateTraffic(name: string) {
  const out = [];
  const hours = 7 * 24;
  const now = Date.now();
  for (let h = hours - 1; h >= 0; h--) {
    const t = now - h * 3600000;
    const r = seeded(name + ":traf:" + Math.floor(t / 3600000));
    const hourOfDay = new Date(t).getUTCHours();
    const bus = hourOfDay >= 8 && hourOfDay <= 21 ? 1 : 0.4;
    const cpm = r.float(80, 1400) * bus;
    out.push({
      time: new Date(t).toISOString(),
      callsPerMin: Math.round(cpm),
      latencyMs: Math.round(r.float(45, 420) * 100) / 100,
      errorRate: Math.round(r.float(0.1, 2.5) * 100) / 100,
    });
  }
  return out;
}

function esc(s: string): string {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\u0000/g, "");
}
