import { clickhouse } from "@/lib/clickhouse";
import { seeded } from "@/lib/mock";
import { isMockEnabled } from "@/lib/mock-mode";

export const CUSTOMERS = [
  { name: "Netflix", region: "us-east-1", plan: "Enterprise" },
  { name: "Acme Corp", region: "eu-west-1", plan: "Business" },
  { name: "Wayne Enterprises", region: "us-east-1", plan: "Enterprise" },
  { name: "Globex Payments", region: "ap-south-1", plan: "Pro" },
  { name: "Umbrella Corp", region: "us-west-2", plan: "Business" },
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
  if (!isMockEnabled()) {
    try {
      const result = await clickhouse.query({
        query: `SELECT customer_name,
            any(region) AS region,
            avg(cpm) AS avg_cpm,
            sum(cpm) AS cpm_samples,
            avg(dur) AS avg_dur,
            sum(errs) AS errs
          FROM (
            SELECT timestamp, customer_name,
              any(region) AS region,
              sum(calls_per_minute) AS cpm,
              avg(avg_duration_ms) AS dur,
              sum(error_count) AS errs
            FROM eventscale.newrelic_metrics
            WHERE timestamp >= (SELECT max(timestamp) FROM eventscale.newrelic_metrics) - INTERVAL 30 DAY
            GROUP BY timestamp, customer_name
          )
          GROUP BY customer_name
          ORDER BY avg_cpm DESC
          LIMIT 50`,
        format: "JSONEachRow",
      });
      const rows = (await result.json()) as Array<{ customer_name: string; region: string; avg_cpm: string; cpm_samples: string; avg_dur: string; errs: string }>;
      return rows.map((r) => {
        // Each sample covers one hour, so hourly-average calls/min * 60 is
        // the call count for that sample; scale the average rate to 30 days.
        const cpm = Number(r.avg_cpm) || 0;
        const calls30d = cpm * 60 * 24 * 30;
        const avgLatencyMs = Math.round((Number(r.avg_dur) || 0) * 100) / 100;
        const errs = Number(r.errs) || 0;
        const sampleCalls = (Number(r.cpm_samples) || 0) * 60;
        const errorRatePct = sampleCalls > 0 ? Math.round((errs / sampleCalls) * 100000) / 1000 : 0;
        return {
          name: r.customer_name,
          region: r.region || "unknown",
          plan: "Live",
          calls30d: Math.round(calls30d),
          callsPerMin: Math.round(cpm),
          avgLatencyMs,
          p95LatencyMs: Math.round(avgLatencyMs * 1.8),
          errorRatePct,
          apdex: Math.max(0.4, Math.min(1, 1 - (Number(r.avg_dur) || 0) / 1200)),
          costMonth: 0,
          trendPct: 0,
          health: errorRatePct > 1.5 ? "critical" : avgLatencyMs > 400 ? "degraded" : "healthy",
        } as CustomerStats;
      });
    } catch (err) {
      console.error("[customers] live list failed:", err);
      return [];
    }
  }

  const customers: CustomerStats[] = CUSTOMERS.map((c) => buildCustomer(c.name, c.region, c.plan));

  try {
    const result = await clickhouse.query({
      query: `SELECT customer_name,
          avg(cpm) AS avg_cpm,
          sum(cpm) AS cpm_samples,
          avg(dur) AS avg_dur,
          sum(errs) AS errs
        FROM (
          SELECT timestamp, customer_name,
            sum(calls_per_minute) AS cpm,
            avg(avg_duration_ms) AS dur,
            sum(error_count) AS errs
          FROM eventscale.newrelic_metrics
          WHERE timestamp >= (SELECT max(timestamp) FROM eventscale.newrelic_metrics) - INTERVAL 30 DAY
          GROUP BY timestamp, customer_name
        )
        GROUP BY customer_name`,
      format: "JSONEachRow",
    });
    const rows = (await result.json()) as Array<{ customer_name: string; avg_cpm: string; cpm_samples: string; avg_dur: string; errs: string }>;
    const byName: Record<string, (typeof rows)[number]> = {};
    for (const r of rows) byName[r.customer_name] = r;

    for (const c of customers) {
      const row = byName[c.name];
      if (row) {
        const cpm = Number(row.avg_cpm) || 0;
        const calls30d = cpm * 60 * 24 * 30;
        c.calls30d = Math.round(calls30d);
        c.callsPerMin = Math.round(cpm);
        c.avgLatencyMs = Math.round((Number(row.avg_dur) || 0) * 100) / 100;
        const errs = Number(row.errs) || 0;
        const sampleCalls = (Number(row.cpm_samples) || 0) * 60;
        c.errorRatePct = sampleCalls > 0 ? Math.round((errs / sampleCalls) * 100000) / 1000 : 0;
        c.apdex = Math.max(0.4, Math.min(1, 1 - (Number(row.avg_dur) || 0) / 1200));
        c.p95LatencyMs = 0;
        c.health = c.errorRatePct > 1.5 ? "critical" : c.avgLatencyMs > 400 ? "degraded" : "healthy";
      }
    }
  } catch (err) {
    console.error("[customers] clickhouse failed, using seeded:", err);
  }

  return customers;
}

export async function getCustomerDetail(name: string) {
  const base = CUSTOMERS.find((c) => c.name.toLowerCase() === name.toLowerCase());
  const stats = buildCustomer(base?.name || name, base?.region || "us-east-1", base?.plan || "Business");

  let traffic: Array<{ time: string; callsPerMin: number; latencyMs: number; errorRate: number }>;
  try {
    const result = await clickhouse.query({
      query: `SELECT hour,
          avg(cpm) AS avg_cpm,
          avg(dur) AS avg_dur,
          sum(errs) AS errs,
          count() AS samples
        FROM (
          SELECT toStartOfHour(timestamp) AS hour, timestamp,
            sum(calls_per_minute) AS cpm,
            avg(avg_duration_ms) AS dur,
            sum(error_count) AS errs
          FROM eventscale.newrelic_metrics
          WHERE customer_name = '${esc(name)}'
            AND timestamp >= (SELECT max(timestamp) FROM eventscale.newrelic_metrics) - INTERVAL 7 DAY
          GROUP BY hour, timestamp
        )
        GROUP BY hour ORDER BY hour`,
      format: "JSONEachRow",
    });
    const rows = (await result.json()) as Array<{ hour: string; avg_cpm: string; avg_dur: string; errs: string; samples: string }>;
    if (rows.length > 0) {
      traffic = rows.map((r) => {
        const cpm = Number(r.avg_cpm) || 0;
        const errs = Number(r.errs) || 0;
        const samples = Math.max(1, Number(r.samples) || 1);
        return {
          time: r.hour,
          callsPerMin: Math.round(cpm),
          latencyMs: Math.round((Number(r.avg_dur) || 0) * 100) / 100,
          errorRate: Math.round((errs / Math.max(1, cpm * 60 * samples)) * 100000) / 1000,
        };
      });
    } else {
      traffic = isMockEnabled() ? generateTraffic(name) : [];
    }
  } catch {
    traffic = isMockEnabled() ? generateTraffic(name) : [];
  }

  const dailyCost = isMockEnabled() ? seeded(name + ":cost").float(400, 2200) : 0;
  const costTrend = isMockEnabled()
    ? Array.from({ length: 30 }, (_, i) => {
        const r = seeded(name + ":cost:" + i);
        return {
          date: new Date(Date.now() - (29 - i) * 86400000).toISOString().slice(0, 10),
          cost: Math.round(dailyCost * r.float(0.8, 1.25) * 100) / 100,
        };
      })
    : [];

  return {
    name: base?.name || name,
    region: base?.region || "us-east-1",
    plan: base?.plan || "Business",
    stats,
    traffic,
    costTrend,
    transactions: isMockEnabled()
      ? ["checkout", "catalog", "search", "auth"].map((t) => {
          const r = seeded(name + ":txn:" + t);
          return {
            name: t,
            callsPerMin: r.int(80, 2400),
            latencyMs: Math.round(r.float(40, 700)),
            errorRate: Math.round(r.float(0.1, 2.5) * 100) / 100,
            apdex: Math.round(r.float(0.6, 0.99) * 100) / 100,
          };
        })
      : [],
    regions: isMockEnabled()
      ? ["us-east-1", "eu-west-1", "ap-south-1"].map((region) => {
          const r = seeded(name + ":reg:" + region);
          return { region, share: Math.round(r.float(10, 45) * 10) / 10, callsPerMin: r.int(100, 1500) };
        })
      : [],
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
