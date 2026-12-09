import { clickhouse } from "@/lib/clickhouse";

export interface DailyRow {
  date: string;
  total: number;
  dodPct: number | null;
  wowPct: number | null;
}

export interface DimSeries {
  name: string;
  series: DailyRow[];
  totalSpend: number;
  avgDaily: number;
  dodPct: number | null;
  wowPct: number | null;
}

export interface DailyCostSummary {
  dates: string[];
  byRegion: DimSeries[];
  byCustomer: DimSeries[];
  fleetDaily: DailyRow[];
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function round1(n: number): number {
  return Math.round((Number(n) || 0) * 10) / 10;
}

function pct(curr: number, prev: number): number | null {
  if (prev <= 0) return null;
  return round1(((curr - prev) / prev) * 100);
}

function buildSeries(
  rawMap: Map<string, Map<string, number>>,
  allDates: string[],
  windowDates: string[],
  outputDates: string[]
): DimSeries[] {
  const result: DimSeries[] = [];
  for (const [name, dateMap] of rawMap.entries()) {
    const series: DailyRow[] = [];
    for (let i = 0; i < windowDates.length; i++) {
      const d = windowDates[i];
      if (!outputDates.includes(d)) continue;
      const total = round2(dateMap.get(d) || 0);
      const prevDay = i > 0 ? round2(dateMap.get(windowDates[i - 1]) || 0) : 0;
      const week7 = windowDates.slice(Math.max(0, i - 7), i);
      const avg7 = week7.length > 0 ? week7.reduce((s, dd) => s + (dateMap.get(dd) || 0), 0) / week7.length : 0;
      series.push({
        date: d,
        total,
        dodPct: i > 0 ? pct(total, prevDay) : null,
        wowPct: week7.length >= 3 ? pct(total, avg7) : null,
      });
    }
    const totalSpend = round2(series.reduce((s, r) => s + r.total, 0));
    const avgDaily = series.length > 0 ? round2(totalSpend / series.length) : 0;
    const last = series[series.length - 1];
    result.push({
      name,
      series,
      totalSpend,
      avgDaily,
      dodPct: last?.dodPct ?? null,
      wowPct: last?.wowPct ?? null,
    });
  }
  return result.sort((a, b) => b.totalSpend - a.totalSpend);
}

export async function getDailyCostSummary(days = 30): Promise<DailyCostSummary> {
  const window = days + 7;

  const [regionRes, custRes] = await Promise.all([
    clickhouse.query({
      query: `SELECT toDate(timestamp) AS d, region, sum(cost_usd) AS cost
        FROM eventscale.resource_cost
        WHERE timestamp >= now() - INTERVAL ${window} DAY
        GROUP BY d, region ORDER BY d`,
      format: "JSONEachRow",
    }),
    clickhouse.query({
      query: `SELECT toDate(rc.timestamp) AS d,
               if(c.name != '', c.name, 'Platform / Shared') AS customer,
               sum(rc.cost_usd * if(l.share > 0, l.share, 1.0)) AS cost
        FROM eventscale.resource_cost rc
        LEFT JOIN eventscale.infra_assets a ON a.region = rc.region AND a.service = rc.service
        LEFT JOIN eventscale.customer_asset_links l ON l.asset_id = a.id AND l.unlinked = 0
        LEFT JOIN eventscale.customers c ON c.id = l.customer_id
        WHERE rc.timestamp >= now() - INTERVAL ${window} DAY
        GROUP BY d, customer ORDER BY d`,
      format: "JSONEachRow",
    }),
  ]);

  const regionRows = (await regionRes.json()) as Array<{ d: string; region: string; cost: string }>;
  const custRows = (await custRes.json()) as Array<{ d: string; customer: string; cost: string }>;

  const allWindowDates = new Set<string>();
  for (const r of regionRows) allWindowDates.add(String(r.d).slice(0, 10));
  for (const r of custRows) allWindowDates.add(String(r.d).slice(0, 10));
  const windowDates = Array.from(allWindowDates).sort();

  const cutoff = windowDates.length > days ? windowDates[windowDates.length - days] : windowDates[0] || "";
  const outputDates = windowDates.filter((d) => d >= cutoff);

  const regionMap = new Map<string, Map<string, number>>();
  for (const r of regionRows) {
    const d = String(r.d).slice(0, 10);
    if (!regionMap.has(r.region)) regionMap.set(r.region, new Map());
    regionMap.get(r.region)!.set(d, (regionMap.get(r.region)!.get(d) || 0) + Number(r.cost));
  }

  const custMap = new Map<string, Map<string, number>>();
  for (const r of custRows) {
    const d = String(r.d).slice(0, 10);
    const name = r.customer || "Platform / Shared";
    if (!custMap.has(name)) custMap.set(name, new Map());
    custMap.get(name)!.set(d, (custMap.get(name)!.get(d) || 0) + Number(r.cost));
  }

  const fleetByDate = new Map<string, number>();
  for (const [, dateMap] of regionMap.entries()) {
    for (const [d, cost] of dateMap.entries()) {
      fleetByDate.set(d, (fleetByDate.get(d) || 0) + cost);
    }
  }

  const fleetDaily: DailyRow[] = [];
  for (let i = 0; i < windowDates.length; i++) {
    const d = windowDates[i];
    if (!outputDates.includes(d)) continue;
    const total = round2(fleetByDate.get(d) || 0);
    const prevDay = i > 0 ? round2(fleetByDate.get(windowDates[i - 1]) || 0) : 0;
    const week7 = windowDates.slice(Math.max(0, i - 7), i);
    const avg7 = week7.length > 0 ? week7.reduce((s, dd) => s + (fleetByDate.get(dd) || 0), 0) / week7.length : 0;
    fleetDaily.push({
      date: d,
      total,
      dodPct: i > 0 ? pct(total, prevDay) : null,
      wowPct: week7.length >= 3 ? pct(total, avg7) : null,
    });
  }

  return {
    dates: outputDates,
    byRegion: buildSeries(regionMap, windowDates, windowDates, outputDates),
    byCustomer: buildSeries(custMap, windowDates, windowDates, outputDates),
    fleetDaily,
  };
}

export async function getFleetDodPct(): Promise<number> {
  try {
    const summary = await getDailyCostSummary(7);
    const last = summary.fleetDaily[summary.fleetDaily.length - 1];
    return last?.dodPct ?? 0;
  } catch {
    return 0;
  }
}

export async function getFleetWowPct(): Promise<number> {
  try {
    const summary = await getDailyCostSummary(14);
    const last = summary.fleetDaily[summary.fleetDaily.length - 1];
    return last?.wowPct ?? 0;
  } catch {
    return 0;
  }
}
