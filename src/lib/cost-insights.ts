// Cost intelligence visualizations fed by real ClickHouse data:
//  1. heatmap    - day-of-week x hour-of-day spend
//  2. waste      - cost vs utilization quadrant (idle = high cost / low util)
//  3. waterfall  - month-over-month change drivers by service
//  4. burn-down  - budget run-rate, projected exhaustion date
//  5. anomaly    - spend series with expected band + deviation markers

import { clickhouse } from "@/lib/clickhouse";
import { listAssetsCost } from "@/lib/assets-cost";
import { listBudgets } from "@/lib/budgets";
import { buildCostDashboard } from "@/lib/cost-engine";

const DAY_LABEL = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const HOUR_LABEL = Array.from({ length: 24 }, (_, h) => (h < 10 ? "0" + h : String(h)) + ":00");

interface HeatCell {
  dow: number;
  hour: number;
  cost: number;
}

export interface WasteAsset {
  id: string;
  name: string;
  service: string;
  region: string;
  provider: string;
  cost30d: number;
  utilization: number;
  wasted30d: number;
  band: "healthy" | "watch" | "idle";
}
export interface WaterfallBar {
  label: string;
  value: number;
  kind: "start" | "delta" | "end";
  deltaSign: "up" | "down";
}

export interface BurnDown {
  id: string;
  name: string;
  team: string;
  amount: number;
  spent: number;
  forecast: number;
  status: string;
  daysElapsed: number;
  daysInMonth: number;
  burnRate: number;
  overrunDate: string | null;
  series: Array<{ date: string; spend: number; budget: number; forecast: number }>;
}

export interface AnomalyPoint {
  date: string;
  cost: number;
  expected: number;
  lower: number;
  upper: number;
  deviation: number;
  direction: "up" | "down";
}

export interface CostInsights {
  heatmap: Array<{ dow: string; hour: string; cost: number }>;
  heatTotal: number;
  peakHour: string;
  peakDow: string;
  weekendSharePct: number;
  waste: {
    idle: WasteAsset[];
    watch: WasteAsset[];
    all: WasteAsset[];
    idleCount: number;
    watchCount: number;
    idleWasted: number;
    totalWasted: number;
    avgUtilization: number;
    utilizationAvailable: boolean;
  };
  waterfall: WaterfallBar[];
  waterfallDelta: number;
  burndowns: BurnDown[];
  burndownAtRisk: number;
  burndownOver: number;
  anomaly: AnomalyPoint[];
  anomalyCount: number;
  series: Array<{ date: string; total: number; expected: number; lower: number; upper: number }>;
}

async function queryRows(sql: string): Promise<Array<Record<string, string>>> {
  const result = await clickhouse.query({ query: sql, format: "JSONEachRow" });
  return (await result.json()) as Array<Record<string, string>>;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function safePromise<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  return fn().catch((err) => {
    console.error(`[cost-insights] ${fn.name} failed: ${err}`);
    return fallback;
  });
}

// ---- 1. Day-of-week x hour-of-day heatmap from real hourly ledger ----
async function buildHeatmap(days = 30, from?: string, to?: string): Promise<{ cells: HeatCell[]; total: number; peakHour: number; peakDow: number; weekendPct: number }> {
  let cells: HeatCell[] = [];
  const dateClause = from && to
    ? `timestamp >= '${from} 00:00:00' AND timestamp <= '${to} 23:59:59'`
    : `timestamp >= now() - INTERVAL ${days} DAY`;
  try {
    const rows = await queryRows(`
      SELECT toDayOfWeek(timestamp) AS dow, toHour(timestamp) AS hour, sum(cost_usd) AS cost
      FROM eventscale.resource_cost
      WHERE ${dateClause}
      GROUP BY dow, hour
      ORDER BY dow, hour`);
    cells = rows.map((r) => ({
      dow: Number(r.dow) % 7, // ClickHouse 1=Mon..7=Sun -> 0=Sun..6=Sat
      hour: Number(r.hour),
      cost: Number(r.cost) || 0,
    }));
  } catch (err) {
    console.error("[cost-insights] heatmap failed:", err);
  }

  const total = cells.reduce((a, c) => a + c.cost, 0);
  let peakHour = 0;
  let peakDow = 0;
  let peakCost = -1;
  for (const c of cells) {
    if (c.cost > peakCost) {
      peakCost = c.cost;
      peakHour = c.hour;
      peakDow = c.dow;
    }
  }
// 0=Sun..6=Sat, so weekend = dow 0 (Sun) and 6 (Sat).
  const weekendRows = cells.filter((c) => c.dow === 0 || c.dow === 6);
  const weekendPct = total ? Math.round((weekendRows.reduce((a, c) => a + c.cost, 0) / total) * 1000) / 10 : 0;

  return { cells, total, peakHour, peakDow, weekendPct };
}

// Configurable waste quadrant thresholds per provider
const WASTE_IDLE_LIMIT = 20; // percent utilization below which asset is "idle"
const WASTE_WATCH_LIMIT = 45;  // percent utilization below which asset is "watch"

// ---- 2. Waste quadrant from real assets + real cost ----
function buildWaste(assets: Awaited<ReturnType<typeof listAssetsCost>>): CostInsights["waste"] {
  const all = assets.assets || [];
  // No CloudWatch utilization ingestion is wired up yet, so `utilization` is
  // a hardcoded 0 for every asset. Rather than flag the entire fleet as
  // "idle waste" on that false signal, only classify idle/watch bands once
  // at least one asset reports a real (nonzero) utilization reading.
  const utilizationAvailable = all.some((a) => (a.utilization ?? 0) > 0);
  const idle: WasteAsset[] = [];
  const watch: WasteAsset[] = [];
  for (const a of utilizationAvailable ? all : []) {
    const u = a.utilization ?? 0;
    const c = a.cost30d ?? 0;
    if (u < WASTE_IDLE_LIMIT && c > 20) {
      idle.push({
        id: a.id,
        name: a.name,
        service: a.service,
        region: a.region,
        provider: a.provider,
        cost30d: round2(c),
        utilization: Math.round(u * 10) / 10,
        wasted30d: round2(c * (1 - u / 100)),
        band: "idle",
      });
    } else if (u < WASTE_WATCH_LIMIT && c > 10) {
      watch.push({
        id: a.id,
        name: a.name,
        service: a.service,
        region: a.region,
        provider: a.provider,
        cost30d: round2(c),
        utilization: Math.round(u * 10) / 10,
        wasted30d: round2(c * (1 - u / 100)),
        band: "watch",
      });
    }
  }
  idle.sort((a, b) => b.wasted30d - a.wasted30d);
  watch.sort((a, b) => b.wasted30d - a.wasted30d);
  const allWasted = utilizationAvailable ? all.reduce((acc, a) => acc + (a.cost30d ?? 0) * (1 - (a.utilization ?? 0) / 100), 0) : 0;
  const avgUtilization = utilizationAvailable && all.length ? all.reduce((a, x) => a + (x.utilization ?? 0), 0) / all.length : 0;
  // Band assignment uses same thresholds from buildWaste; scatter chart re-evaluates inline
  const scatter: WasteAsset[] = all
    .filter((a) => (a.cost30d ?? 0) > 1)
    .map((a) => ({
      id: a.id,
      name: a.name,
      service: a.service,
      region: a.region,
      provider: a.provider,
      cost30d: round2(a.cost30d ?? 0),
      utilization: Math.round((a.utilization ?? 0) * 10) / 10,
      wasted30d: utilizationAvailable ? round2((a.cost30d ?? 0) * (1 - (a.utilization ?? 0) / 100)) : 0,
      band: (utilizationAvailable
        ? (a.utilization ?? 0) < WASTE_IDLE_LIMIT ? "idle" : (a.utilization ?? 0) < WASTE_WATCH_LIMIT ? "watch" : "healthy"
        : "healthy") as WasteAsset["band"],
    }))
    .sort((a, b) => b.cost30d - a.cost30d);
  return {
    idle: idle.slice(0, 12),
    watch: watch.slice(0, 12),
    all: scatter,
    idleCount: idle.length,
    watchCount: watch.length,
    idleWasted: round2(idle.reduce((a, x) => a + x.wasted30d, 0)),
    totalWasted: round2(allWasted),
    avgUtilization: Math.round(avgUtilization * 10) / 10,
    utilizationAvailable,
  };
}

// ---- 3. Month-over-month waterfall by service ----
function buildWaterfall(groups: Array<{ key: string; total: number; changePct: number | null }>): WaterfallBar[] {
  const deltas = (groups || [])
    .map((g) => ({
      label: g.key,
      // Reconstruct the previous period value from changePct. When there's
      // no meaningful ratio (no change, or the baseline was too small to
      // express as a percentage — changePct is null), treat previous ≈ current.
      prev: g.changePct ? Math.round((g.total / (1 + g.changePct / 100)) * 100) / 100 : g.total,
      cur: g.total,
    }))
    .sort((a, b) => Math.abs(b.cur - b.prev) - Math.abs(a.cur - a.prev))
    .slice(0, 7);

  const start = deltas.reduce((a, d) => a + d.prev, 0);
  const bars: WaterfallBar[] = [{ label: "Start", value: round2(start), kind: "start", deltaSign: "up" }];
  let running = start;
  for (const d of deltas) {
    const delta = round2(d.cur - d.prev);
    bars.push({
      label: d.label,
      value: Math.abs(delta),
      kind: "delta",
      deltaSign: delta >= 0 ? "up" : "down",
    });
    running += delta;
  }
  bars.push({ label: "End", value: round2(running), kind: "end", deltaSign: "up" });
  return bars;
}

// ---- 4. Budget burn-down with projected exhaustion date ----
function buildBurnDowns(budgets: Awaited<ReturnType<typeof listBudgets>>): CostInsights["burndowns"] {
  return (budgets || []).map((b) => {
    let overrunDate: string | null = null;
    const perDay = Math.max(0.01, b.forecast / Math.max(1, b.daysInMonth));
    if (b.amount > 0) {
      const daysToExhaust = Math.floor((b.amount - b.mtdSpend) / perDay);
      const date = new Date(Date.now() + daysToExhaust * 86400000);
      if (daysToExhaust >= 0 && daysToExhaust <= b.daysInMonth) {
        overrunDate = date.toISOString().slice(0, 10);
      } else if (daysToExhaust < 0) {
        overrunDate = "already exceeded";
      }
    }

    const todayIdx = Math.max(0, Math.min(b.daysElapsed - 1, 29));
    const projected = b.mtdSpend + perDay * (b.daysInMonth - b.daysElapsed);
    const series = b.series.map((s, i) => {
      const linearForecast =
        i <= todayIdx
          ? b.mtdSpend * ((i + 1) / (todayIdx + 1))
          : projected - perDay * (b.daysInMonth - (i + 1));
      return {
        date: s.date,
        spend: s.spend,
        budget: s.budget,
        forecast: Math.round(Math.max(0, linearForecast) * 100) / 100,
      };
    });

    return {
      id: b.id,
      name: b.name,
      team: b.team,
      amount: b.amount,
      spent: b.mtdSpend,
      forecast: b.forecast,
      status: b.status,
      daysElapsed: b.daysElapsed,
      daysInMonth: b.daysInMonth,
      burnRate: b.burnRate,
      overrunDate,
      series,
    };
  });
}

// ---- 5. Spend series with expected band + anomaly markers ----
function buildAnomaly(series: Array<{ time: string; total: number }>, horizonDays: number): { anomalies: AnomalyPoint[]; band: Array<{ date: string; total: number; expected: number; lower: number; upper: number }> } {
  const values = series.map((s) => s.total);
  const mean = values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
  const variance = values.length ? values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length : 0;
  const sd = Math.sqrt(variance) || mean * 0.05 || 1;

  const band = series.map((s) => {
    const expected = round2(mean);
    return {
      date: s.time.slice(0, 10),
      total: round2(s.total),
      expected,
      lower: round2(Math.max(0, mean - 1.5 * sd)),
      upper: round2(mean + 1.5 * sd),
    };
  });

  const anomalies: AnomalyPoint[] = [];
  series.forEach((s) => {
    const dev = (s.total - mean) / sd;
    if (Math.abs(dev) > 1.8) {
      anomalies.push({
        date: s.time.slice(0, 10),
        cost: round2(s.total),
        expected: round2(mean),
        lower: round2(Math.max(0, mean - 1.5 * sd)),
        upper: round2(mean + 1.5 * sd),
        deviation: Math.round(dev * 100) / 100,
        direction: dev > 0 ? "up" : "down",
      });
    }
  });
  anomalies.sort((a, b) => b.deviation - a.deviation);
  void horizonDays;
  return { anomalies: anomalies.slice(0, 10), band };
}

export async function costInsights(days = 30, from?: string, to?: string): Promise<CostInsights> {
  const [heat, assets, budgets, dashboard] = await Promise.all([
    safePromise(() => buildHeatmap(days, from, to), { cells: [], total: 0, peakHour: 0, peakDow: 0, weekendPct: 0 }),
    safePromise(() => listAssetsCost(), {
      summary: { total: 0, cost30d: 0, cost7d: 0, estMonthly: 0, eventCost: 0, eventCount: 0, avgUtilization: 0 },
      byService: [], byProvider: [], byRegion: [], assets: [],
    }),
    safePromise(() => listBudgets(), [] as any[]),
    safePromise(
      () => buildCostDashboard({ days, from, to, granularity: "daily", groupBy: "service", forecast: false }),
      { meta: { generatedAt: "", granularity: "daily", metric: "unblended", days, groupBy: "service", currency: "USD", dataAsOf: null }, total: 0, previousTotal: 0, changePct: 0, dailyAverage: 0, forecastNext30: 0, accounts: [], series: [], groups: [], anomalies: [] }
    ),
  ]);

  const waste = buildWaste(assets);
  const waterfall = buildWaterfall(dashboard.groups || []);
  const burndowns = buildBurnDowns(budgets);
  const { anomalies, band } = buildAnomaly(
    (dashboard.series || []).map((p) => ({ time: p.time, total: p.total })),
    days
  );

  const heatmap = heat.cells.map((c) => ({
    dow: DAY_LABEL[c.dow],
    hour: HOUR_LABEL[c.hour],
    cost: round2(c.cost),
  }));

  const burndownAtRisk = burndowns.filter((b) => b.status === "at-risk").length;
  const burndownOver = burndowns.filter((b) => b.status === "over").length;

  return {
    heatmap,
    heatTotal: round2(heat.total),
    peakHour: HOUR_LABEL[heat.peakHour],
    peakDow: DAY_LABEL[heat.peakDow],
    weekendSharePct: heat.weekendPct,
    waste,
    waterfall,
    waterfallDelta: round2(waterfall[waterfall.length - 1]?.value - waterfall[0]?.value || 0),
    burndowns,
    burndownAtRisk,
    burndownOver,
    anomaly: anomalies,
    anomalyCount: anomalies.length,
    series: band,
  };
}
