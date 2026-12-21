import { listCustomerStats, CUSTOMERS } from "@/lib/customers";
import { attributedHourlyCost } from "@/lib/attributed-cost";
import { chSelect } from "@/lib/clickhouse";
import { seeded } from "@/lib/mock";
import { isMockEnabled } from "@/lib/mock-mode";
import { seedMetricHistory } from "@/lib/scraper";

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
  await seedMetricHistory().catch(() => {});
  const nowMs = Date.now();
  const [customers, attributedRows, txnRows] = await Promise.all([
    listCustomerStats(),
    attributedHourlyCost({ fromMs: nowMs - 30 * 86400000, toMs: nowMs }).catch(() => []),
    chSelect<{ customer_name: string; transaction_name: string; cpm_sum: string; avg_cpm: string }>(
      `SELECT customer_name, transaction_name,
              sum(cpm) AS cpm_sum, avg(cpm) AS avg_cpm
       FROM (
         SELECT timestamp, customer_name, transaction_name, sum(calls_per_minute) AS cpm
         FROM eventscale.newrelic_metrics
         WHERE timestamp >= (SELECT max(timestamp) FROM eventscale.newrelic_metrics) - INTERVAL 30 DAY
           AND transaction_name != ''
         GROUP BY timestamp, customer_name, transaction_name
       )
       GROUP BY customer_name, transaction_name`
    ).catch(() => [] as Array<{ customer_name: string; transaction_name: string; cpm_sum: string; avg_cpm: string }>),
  ]);

  // Live 30-day cloud cost allocated to each customer using the same
  // attributed-cost model as Cost Explorer / planned events.
  const costByCustomer = new Map<string, number>();
  for (const r of attributedRows) {
    const key = String(r.customer || "").toLowerCase();
    if (!key) continue;
    costByCustomer.set(key, (costByCustomer.get(key) ?? 0) + (Number(r.cost) || 0));
  }

  const byCustomer: UnitEconomics["byCustomer"] = customers.map((c) => {
    const liveCost = costByCustomer.get(String(c.name || "").toLowerCase());
    const costMonth = isMockEnabled() ? c.costMonth : round2(liveCost ?? 0);
    const costPer1000 = c.calls30d > 0 ? (costMonth / c.calls30d) * 1000 : 0;
    return {
      name: c.name,
      costMonth,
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

  // Real New Relic transaction names (e.g. getEntitlements,
  // getActiveSubscriptions, getUserSettings) — no hardcoded demo names.
  const calls30dByCustomer = new Map<string, number>();
  for (const c of byCustomer) {
    calls30dByCustomer.set(String(c.name || "").toLowerCase(), c.calls30d);
  }
  const txnMap = new Map<string, { calls30d: number; cost: number }>();
  const customerTxnCpm = new Map<string, number>();
  for (const r of txnRows) {
    const custKey = String(r.customer_name || "").toLowerCase();
    const name = String(r.transaction_name || "").trim();
    const cpm = Number(r.cpm_sum) || 0;
    if (!name || cpm <= 0) continue;
    customerTxnCpm.set(custKey, (customerTxnCpm.get(custKey) ?? 0) + cpm);
  }
  for (const r of txnRows) {
    const custKey = String(r.customer_name || "").toLowerCase();
    const name = String(r.transaction_name || "").trim();
    const cpm = Number(r.cpm_sum) || 0;
    const avgCpm = Number(r.avg_cpm) || 0;
    if (!name || cpm <= 0) continue;
    const custTotal = customerTxnCpm.get(custKey) || 1;
    const share = cpm / custTotal;
    const custCost = costByCustomer.get(custKey) ?? 0;
    const custCalls = calls30dByCustomer.get(custKey) ?? avgCpm * 60 * 24 * 30;
    const entry = txnMap.get(name) || { calls30d: 0, cost: 0 };
    entry.calls30d += custCalls * share;
    entry.cost += custCost * share;
    txnMap.set(name, entry);
  }
  const byTransaction: UnitEconomics["byTransaction"] = Array.from(txnMap.entries())
    .map(([name, v]) => {
      const calls30d = Math.round(v.calls30d);
      return {
        name,
        costMonth: round2(v.cost),
        calls30d,
        costPer1000: calls30d ? round2((v.cost / calls30d) * 1000) : 0,
        share: totalCostMonth ? round2((v.cost / totalCostMonth) * 100) : 0,
      };
    })
    .sort((a, b) => b.calls30d - a.calls30d)
    .slice(0, 12);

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

export { CUSTOMERS };
