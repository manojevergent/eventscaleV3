import { clickhouse } from "@/lib/clickhouse";
import { seedMetricHistory } from "@/lib/scraper";

export type SliType = "availability" | "latency" | "error-rate";

export interface Slo {
  id: string;
  name: string;
  description: string;
  sli: SliType;
  target: number;
  thresholdMs?: number;
  scope: string;
  measured: number;
  errorBudgetPct: number;
  consumedPct: number;
  burnRate: number;
  status: "healthy" | "warning" | "critical";
  spark: number[];
}

interface DayStat {
  cpm: number;
  errs: number;
  n: number;
  fast: number;
  es: number;
}

function metricFor(sli: SliType, d: DayStat): number {
  switch (sli) {
    case "availability":
      return d.cpm > 0 ? 1 - d.errs / (d.cpm * 60) : 1;
    case "latency":
      return d.n > 0 ? d.fast / d.n : 1;
    case "error-rate":
      return d.n > 0 ? 1 - d.es / d.n : 1;
  }
}

async function statsFor(where: string): Promise<{ current: DayStat; daily: Array<{ date: string; stat: DayStat }> }> {
  const curRes = await clickhouse.query({
    query: `SELECT sum(calls_per_minute) AS cpm, sum(error_count) AS errs, count() AS n,
        countIf(avg_duration_ms < 400) AS fast, countIf(error_count > 0) AS es
      FROM eventscale.newrelic_metrics WHERE ${where} AND timestamp >= now() - INTERVAL 30 DAY`,
    format: "JSONEachRow",
  });
  const r = ((await curRes.json()) as Array<{ cpm: string; errs: string; n: string; fast: string; es: string }>)[0];
  const current: DayStat = {
    cpm: Number(r?.cpm || 0),
    errs: Number(r?.errs || 0),
    n: Number(r?.n || 0),
    fast: Number(r?.fast || 0),
    es: Number(r?.es || 0),
  };

  const dayRes = await clickhouse.query({
    query: `SELECT toDate(timestamp) AS d, sum(calls_per_minute) AS cpm, sum(error_count) AS errs, count() AS n,
        countIf(avg_duration_ms < 400) AS fast, countIf(error_count > 0) AS es
      FROM eventscale.newrelic_metrics WHERE ${where} AND timestamp >= now() - INTERVAL 7 DAY
      GROUP BY d ORDER BY d`,
    format: "JSONEachRow",
  });
  const daily = ((await dayRes.json()) as Array<{ d: string; cpm: string; errs: string; n: string; fast: string; es: string }>).map((x) => ({
    date: x.d,
    stat: { cpm: Number(x.cpm), errs: Number(x.errs), n: Number(x.n), fast: Number(x.fast), es: Number(x.es) } as DayStat,
  }));
  return { current, daily };
}

export async function listSlos(): Promise<{ slos: Slo[]; summary: { healthy: number; warning: number; critical: number } }> {
  await seedMetricHistory().catch(() => {});
  const slos: Slo[] = [];

  const definitions: Array<{ id: string; name: string; description: string; sli: SliType; target: number; thresholdMs?: number; scope: string; where: string }> = [
    { id: "api-availability", name: "API availability", description: "Share of requests answered without error across all customers", sli: "availability", target: 99.95, scope: "Global", where: "1 = 1" },
    { id: "latency-sla", name: "Latency SLA (p95 < 400ms)", description: "% of 5-min windows where average latency stays under 400ms", sli: "latency", target: 99, thresholdMs: 400, scope: "Global", where: "1 = 1" },
    { id: "checkout-success", name: "Checkout success", description: "Availability of the checkout transaction end-to-end", sli: "availability", target: 99.9, scope: "checkout", where: "transaction_name = 'checkout'" },
    { id: "search-availability", name: "Search availability", description: "Availability of search and suggestions", sli: "availability", target: 99.5, scope: "search", where: "transaction_name = 'search'" },
    { id: "payments-errors", name: "Payments error budget", description: "Keep payment transaction error windows under 1%", sli: "error-rate", target: 99, scope: "payments", where: "transaction_name = 'checkout' AND region = 'us-east-1'" },
    { id: "acme-availability", name: "Acme Corp availability", description: "Availability guaranteed to the largest enterprise customer", sli: "availability", target: 99.9, scope: "Acme Corp", where: "customer_name = 'Acme Corp'" },
  ];

  for (const def of definitions) {
    try {
      const { current, daily } = await statsFor(def.where);
      const measured = metricFor(def.sli, current) * 100;
      const spark = daily.map((d) => Math.round(metricFor(def.sli, d.stat) * 10000) / 100);

      if (current.n === 0 && current.cpm === 0) {
        slos.push(makeSlo(def, 0, []));
        continue;
      }
      slos.push(makeSlo(def, measured, spark));
    } catch (err) {
      console.error("[slos] failed for", def.id, err);
      slos.push(makeSlo(def, 0, []));
    }
  }

  const summary = {
    healthy: slos.filter((s) => s.status === "healthy").length,
    warning: slos.filter((s) => s.status === "warning").length,
    critical: slos.filter((s) => s.status === "critical").length,
  };
  return { slos, summary };
}

function makeSlo(def: { id: string; name: string; description: string; sli: SliType; target: number; thresholdMs?: number; scope: string }, measured: number, spark: number[]): Slo {
  const target = def.target;
  const errorBudgetPct = Math.round((target - measured) * 100) / 100;
  const slippage = Math.max(0, (100 - measured) / 100);
  const budget = (100 - target) / 100;
  const burnRate = budget > 0 ? slippage / budget : 1;
  const consumedPct = Math.min(1000, Math.round(burnRate * 1000) / 10);
  const status: Slo["status"] = measured >= target ? "healthy" : burnRate > 2 ? "critical" : burnRate > 1.2 ? "warning" : "healthy";
  return {
    id: def.id,
    name: def.name,
    description: def.description,
    sli: def.sli,
    target,
    thresholdMs: def.thresholdMs,
    scope: def.scope,
    measured: Math.round(measured * 100) / 100,
    errorBudgetPct,
    consumedPct,
    burnRate: Math.round(burnRate * 100) / 100,
    status,
    spark,
  };
}
