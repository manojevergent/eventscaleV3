import { listCustomerStats, CUSTOMERS } from "@/lib/customers";
import { seeded } from "@/lib/mock";
import { isMockEnabled } from "@/lib/mock-mode";
import { seedMetricHistory } from "@/lib/scraper";

const TRANSACTIONS = ["checkout", "catalog", "search", "auth"];

export interface UnitEconomics {
  summary: {
    totalCostMonth: number;
    totalCalls30d: number;
    costPer1000Requests: number;
    costPerRequestCents: number;
    costPer1000Transactions: number;
    bestCustomer: string;
    worstCustomer: string;
  };
  byCustomer: Array<{
    name: string;
    costMonth: number;
    calls30d: number;
    costPer1000: number;
    costPerRequestCents: number;
    changePct: number;
    benchmark: "above" | "below" | "p50" | "p90";
  }>;
  byTransaction: Array<{ name: string; costMonth: number; calls30d: number; costPer1000: number; share: number }>;
  trend: Array<{ date: string; costPer1000: number; costPer1000Prev: number }>;
  benchmarks: { p50: number; p90: number };
}

export async function getUnitEconomics(): Promise<UnitEconomics> {
  // Real New Relic traffic is ingested in the background when the ledger is
  // empty/stale (no mock seeding — syncTrafficToClickhouse only stores live
  // NRQL data parsed through the customer pipeline).
  try {
    const { maybeAutoSyncTraffic } = await import("@/lib/nrql-traffic");
    await maybeAutoSyncTraffic(168);
  } catch {}
  const customers = await listCustomerStats();

  const byCustomer: UnitEconomics["byCustomer"] = customers.map((c) => {
    const costPer1000 = c.calls30d > 0 ? (c.costMonth / c.calls30d) * 1000 : 0;
    return {
      name: c.name,
      costMonth: c.costMonth,
      calls30d: c.calls30d,
      costPer1000: round2(costPer1000),
      costPerRequestCents: round2(costPer1000 / 10),
      changePct: c.trendPct,
      benchmark: "p50" as const,
    };
  });

  const sorted = [...byCustomer].sort((a, b) => a.costPer1000 - b.costPer1000);
  const p50 = sorted.length ? sorted[Math.floor(sorted.length * 0.5)].costPer1000 : 0;
  const p90 = sorted.length ? sorted[Math.floor(sorted.length * 0.9)].costPer1000 : 0;

  for (const c of byCustomer) {
    c.benchmark = c.costPer1000 >= p90 ? "p90" : c.costPer1000 <= p50 ? "below" : "above";
  }

  const totalCostMonth = byCustomer.reduce((a, c) => a + c.costMonth, 0);
  const totalCalls30d = byCustomer.reduce((a, c) => a + c.calls30d, 0);
  const costPer1000Requests = totalCalls30d ? (totalCostMonth / totalCalls30d) * 1000 : 0;

  // Transaction-level split: derive per-transaction call mix from the real
  // newrelic_metrics ledger when available, otherwise distribute total cost
  // across the standard transaction set with a deterministic weighting.
  let byTransaction: UnitEconomics["byTransaction"];
  try {
    const { clickhouse } = await import("@/lib/clickhouse");
    const res = await clickhouse.query({
      query: `SELECT transaction_name AS name, sum(calls_per_minute * 5) AS calls
        FROM eventscale.newrelic_metrics
        WHERE timestamp >= now() - INTERVAL 30 DAY
        GROUP BY transaction_name ORDER BY calls DESC`,
      format: "JSONEachRow",
    });
    const rows = (await res.json()) as Array<{ name: string; calls: string }>;
    const liveRows = rows.filter((r) => Number(r.calls) > 0);
    if (liveRows.length > 0) {
      const totalCalls = liveRows.reduce((a, r) => a + Number(r.calls), 0);
      byTransaction = liveRows.slice(0, 8).map((r) => {
        const calls30d = Math.round(Number(r.calls));
        const share = totalCalls > 0 ? Number(r.calls) / totalCalls : 0;
        const costMonth = totalCostMonth * share;
        return {
          name: r.name,
          costMonth: round2(costMonth),
          calls30d,
          costPer1000: calls30d ? round2((costMonth / calls30d) * 1000) : 0,
          share: round2(share * 100),
        };
      });
    } else {
      byTransaction = fallbackTransactions(customers, totalCostMonth);
    }
  } catch {
    byTransaction = fallbackTransactions(customers, totalCostMonth);
  }

  const trend = Array.from({ length: 30 }, (_, i) => {
    const date = new Date(Date.now() - (29 - i) * 86400000).toISOString().slice(0, 10);
    const calls = totalCalls30d / 30;
    const cost = totalCostMonth / 30;
    return {
      date,
      costPer1000: calls ? round2((cost / calls) * 1000) : 0,
      costPer1000Prev: 0,
    };
  });

  const best = [...byCustomer].sort((a, b) => a.costPer1000 - b.costPer1000)[0];
  const worst = [...byCustomer].sort((a, b) => b.costPer1000 - a.costPer1000)[0];

  return {
    summary: {
      totalCostMonth,
      totalCalls30d,
      costPer1000Requests: round2(costPer1000Requests),
      costPerRequestCents: round2(costPer1000Requests / 10),
      costPer1000Transactions: round2((byTransaction.reduce((a, t) => a + t.costMonth, 0) / byTransaction.reduce((a, t) => a + t.calls30d, 0)) * 1000),
      bestCustomer: best?.name || "",
      worstCustomer: worst?.name || "",
    },
    byCustomer,
    byTransaction,
    trend,
    benchmarks: { p50, p90: round2(p90) },
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// Deterministic fallback: split total cost across the standard transaction set
// by a fixed weighting when no live per-transaction traffic data exists.
function fallbackTransactions(customers: Array<{ name: string; callsPerMin: number }>, totalCostMonth: number): UnitEconomics["byTransaction"] {
  const weights: Record<string, number> = { checkout: 0.34, catalog: 0.26, search: 0.22, auth: 0.18 };
  const callsPerMinByTxn: Record<string, number> = { checkout: 0, catalog: 0, search: 0, auth: 0 };
  for (const c of customers) {
    const rnd = seeded(c.name + ":ue:mix");
    for (const t of Object.keys(weights)) {
      callsPerMinByTxn[t] += Math.round(c.callsPerMin * rnd.float(0.15, 0.45));
    }
  }
  return Object.entries(weights).map(([t, w]) => {
    const calls30d = callsPerMinByTxn[t] * 43200;
    const costMonth = totalCostMonth * w;
    return {
      name: t,
      costMonth: round2(costMonth),
      calls30d,
      costPer1000: calls30d ? round2((costMonth / calls30d) * 1000) : 0,
      share: totalCostMonth ? round2(w * 100) : 0,
    };
  });
}

export { CUSTOMERS };
