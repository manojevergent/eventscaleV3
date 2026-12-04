import { listAccounts, getAccount, ProviderAccount } from "@/lib/accounts";
import { seeded, hourlyResourceCost, forecastSeries, trendAnomalies } from "@/lib/mock";
import { isMockEnabled } from "@/lib/mock-mode";
import { fetchAwsCost, fetchAwsCostForecast, isAwsConfigured } from "@/lib/providers/aws";

const AWS_SERVICE_WEIGHTS: Record<string, number> = {
  AmazonEC2: 0.3,
  AmazonEBS: 0.08,
  AmazonS3: 0.08,
  AmazonRDS: 0.12,
  AWSLambda: 0.06,
  AmazonDynamoDB: 0.1,
  AmazonElasticLoadBalancing: 0.05,
  AmazonECS: 0.06,
  AmazonRoute53: 0.02,
  AmazonCloudFront: 0.07,
  AmazonSNS: 0.01,
  AmazonCloudWatch: 0.05,
};

const GCP_SERVICE_WEIGHTS: Record<string, number> = {
  "Compute Engine": 0.34,
  "Cloud Storage": 0.08,
  "Cloud SQL": 0.12,
  BigQuery: 0.14,
  "GKE Cluster": 0.1,
  "Cloud Load Balancing": 0.06,
  "Pub/Sub": 0.04,
  "Cloud Functions": 0.08,
  "Cloud Monitoring": 0.04,
};

const REGION_WEIGHTS: Record<string, number> = {
  "us-east-1": 0.34,
  "us-west-2": 0.22,
  "eu-west-1": 0.2,
  "ap-south-1": 0.14,
  "eu-central-1": 0.1,
};

const TEAMS = ["Engineering", "Data", "Growth", "Core", "Security"];
const ENVIRONMENTS = ["prod", "staging", "dev"];

function allocGroup(svc: string, groupBy: string): string {
  if (!isMockEnabled()) return "total";
  if (groupBy === "team") return seeded(svc + ":team").pick(TEAMS);
  if (groupBy === "env") return seeded(svc + ":env").pick(ENVIRONMENTS);
  return "total";
}

export function serviceWeights(provider: string): Record<string, number> {
  return provider === "gcp" ? GCP_SERVICE_WEIGHTS : AWS_SERVICE_WEIGHTS;
}

function accountBaseDaily(acc: ProviderAccount): number {
  if (!isMockEnabled()) return 0;
  const rnd = seeded(acc.id + ":base");
  return rnd.float(1800, 4600);
}

function dateKey(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

// A period-over-period % change computed against a near-zero previous-period
// cost (a fraction of a cent) blows up to numbers like +28,147,497,600% —
// mathematically correct but meaningless. Below this baseline there isn't
// enough prior spend to express a percentage; callers should render "New"
// or "—" instead of a number.
const CHANGE_PCT_MIN_BASELINE = 1;
function safeChangePct(current: number, previous: number): number | null {
  if (previous < CHANGE_PCT_MIN_BASELINE) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

export interface CostParams {
  accountId?: string;
  days?: number;
  from?: string;
  to?: string;
  granularity?: "daily" | "hourly" | "monthly";
  metric?: "amortized" | "unblended";
  groupBy?: "service" | "region" | "account" | "team" | "env" | "none";
  forecast?: boolean;
}

type DashboardResult = Awaited<ReturnType<typeof buildCostDashboardInner>>;

// Cost Explorer data only changes daily; the demo series is deterministic for a
// given day. Cache dashboard builds for 2 minutes so overlapping page loads and
// the multiple widgets on a page don't re-pay the full account loop / AWS calls.
const CACHE_TTL_MS = 120_000;

// Cache the max-date staleness check for 5 minutes — it's shared across all
// param combinations, so without this it fires once per unique param combo per
// 2-min cache window (many times per hour on a busy dashboard).
let stalenessCache: { ts: number; effectiveNow: number; dataAsOf: string | null } | null = null;
const STALENESS_TTL_MS = 300_000;
const MAX_CACHE_SIZE = 32; // reduced from 64: cost dashboard rebuilt less frequently

interface DashboardCacheEntry {
  ts: number;
  value: Promise<DashboardResult>;
}

const dashboardCache = new Map<string, DashboardCacheEntry>();

function expireOldEntries() {
  const now = Date.now();
  for (const [k, v] of dashboardCache) {
    if (now - v.ts > CACHE_TTL_MS) {
      dashboardCache.delete(k);
    }
  }
}

// Clean before each build to keep cache size bounded
expireOldEntries();

export function buildCostDashboard(params: CostParams): Promise<DashboardResult> {
  const key = JSON.stringify(params);
  const hit = dashboardCache.get(key);
  if (hit && Date.now() - hit.ts < CACHE_TTL_MS) return hit.value;

  const value = buildCostDashboardInner(params).catch((err) => {
    dashboardCache.delete(key);
    throw err;
  });
  dashboardCache.set(key, { ts: Date.now(), value });
  if (dashboardCache.size > MAX_CACHE_SIZE) {
    let oldestKey: string | null = null;
    let oldestTs = Infinity;
    for (const [k, v] of dashboardCache) {
      if (v.ts < oldestTs) {
        oldestTs = v.ts;
        oldestKey = k;
      }
    }
    if (oldestKey) dashboardCache.delete(oldestKey);
  }
  return value;
}

async function buildCostDashboardInner(params: CostParams) {
  const granularity = params.granularity || "daily";
  const metric = params.metric || "amortized";
  const groupBy = params.groupBy || "service";
  const doForecast = params.forecast !== false;
  const now = Date.now();

  // When no explicit date range is requested, check if the ledger has data for the
  // current window. If the most recent row is more than 2 days old (stale credentials,
  // failed sync, etc.) shift the window back so the dashboard shows real data instead
  // of an empty "last N days" chart. The shifted anchor is exposed in meta.dataAsOf
  // so the UI can render a staleness banner.
  let effectiveNow = now;
  let dataAsOf: string | null = null;
  if (!params.from && !params.to && granularity !== "hourly") {
    if (stalenessCache && now - stalenessCache.ts < STALENESS_TTL_MS) {
      effectiveNow = stalenessCache.effectiveNow;
      dataAsOf = stalenessCache.dataAsOf;
    } else {
      try {
        const { clickhouse: chClient } = await import("@/lib/clickhouse");
        const maxRows = await chClient
          .query({ query: `SELECT max(toDate(timestamp)) AS d FROM eventscale.resource_cost`, format: "JSONEachRow" })
          .then((r) => r.json() as Promise<Array<{ d: string }>>);
        const maxDate = maxRows[0]?.d;
        if (maxDate && maxDate > "2000-01-01") {
          const maxMs = new Date(maxDate + "T23:59:59Z").getTime();
          if (maxMs < now - 2 * 86400000) {
            effectiveNow = maxMs;
            dataAsOf = maxDate;
          }
        }
        stalenessCache = { ts: now, effectiveNow, dataAsOf };
      } catch {}
    }
  }

  let days = params.days || 30;
  const dayKeys: string[] = [];

  if (params.from && params.to) {
    const fromDate = new Date(params.from + "T00:00:00Z");
    const toDate = new Date(params.to + "T00:00:00Z");
    days = Math.max(1, Math.round((toDate.getTime() - fromDate.getTime()) / 86400000)) + 1;
    let cur = new Date(fromDate);
    while (cur <= toDate) {
      dayKeys.push(dateKey(cur.getTime()));
      cur = new Date(cur.getTime() + 86400000);
    }
  } else {
    days = Math.min(365, Math.max(1, params.days || 30));
    for (let d = days - 1; d >= 0; d--) dayKeys.push(dateKey(effectiveNow - d * 86400000));
  }

  const accounts: ProviderAccount[] = params.accountId
    ? ([await getAccount(params.accountId, true)].filter(Boolean) as ProviderAccount[])
    : await listAccounts(true);

  const { focusHasData } = await import("@/lib/focus");
  if (granularity !== "hourly" && (await focusHasData())) {
    return buildFromFocus(params, days, granularity, metric, groupBy, doForecast);
  }

  const activeAccounts = accounts.filter((a) => a.provider !== "newrelic");
  const realAws = activeAccounts.filter((a) => a.provider === "aws" && isAwsConfigured(a.config));
  const amortFactor = metric === "amortized" ? 0.955 : 1;

  type GroupMap = Record<string, number>;
  const series: Array<{ time: string; total: number; previous: number; change: number | null; forecast?: number; groups: GroupMap }> = [];
  const groupTotals: Record<string, number> = {};
  const groupPrevTotals: Record<string, number> = {};
  let total = 0;
  let previousTotal = 0;

  const prevKeys: string[] = [];
  for (let d = days; d >= 1; d--) prevKeys.push(dateKey(now - d * 86400000));

  // Initialise series skeleton.
  if (granularity === "hourly") {
    const hours = Math.min(72, Math.max(24, days <= 3 ? 48 : 24));
    for (let i = hours - 1; i >= 0; i--) {
      const t = now - i * 3600000;
      series.push({ time: new Date(t).toISOString(), total: 0, previous: 0, change: 0, groups: {} });
    }
  } else {
    for (const k of dayKeys) series.push({ time: k, total: 0, previous: 0, change: 0, groups: {} });
  }

  // 1. Query ClickHouse resource_cost directly for this exact date window
  const startStr = (dayKeys[0] || dateKey(now - 30 * 86400000)) + " 00:00:00";
  const endStr = (dayKeys[dayKeys.length - 1] || dateKey(now)) + " 23:59:59";
  const { clickhouse } = await import("@/lib/clickhouse");

  const chCostRows = await clickhouse.query({
    query: `SELECT
        toStartOfDay(timestamp) AS day_ts,
        service,
        region,
        account_id,
        sum(cost_usd) AS cost
      FROM eventscale.resource_cost
      WHERE timestamp >= '${startStr}' AND timestamp <= '${endStr}'
      ${params.accountId ? `AND account_id = {accountId:String}` : ""}
      GROUP BY day_ts, service, region, account_id
      ORDER BY day_ts ASC`,
    query_params: params.accountId ? { accountId: params.accountId } : undefined,
    format: "JSONEachRow",
  }).then((r) => r.json() as Promise<Array<{ day_ts: string; service: string; region: string; account_id: string; cost: string }>>)
    .catch(() => []);

  if (chCostRows.length > 0) {
    const byDate: Record<string, Record<string, number>> = {};
    for (const r of chCostRows) {
      const dKey = r.day_ts.slice(0, 10);
      byDate[dKey] = byDate[dKey] || {};
      const g = groupBy === "region" ? r.region
        : groupBy === "account" ? r.account_id
        : groupBy === "service" ? r.service
        : groupBy === "none" ? "total"
        : "unclassified"; // team/env: no real dimension in the ledger yet
      const amt = Number(r.cost) || 0;
      byDate[dKey][g] = (byDate[dKey][g] || 0) + amt;
      groupTotals[g] = (groupTotals[g] || 0) + amt;
    }

    for (const p of series) {
      const dKey = p.time.slice(0, 10);
      const gmap = byDate[dKey] || {};
      for (const [g, v] of Object.entries(gmap)) {
        p.groups[g] = (p.groups[g] || 0) + v;
      }
      p.total = Object.values(gmap).reduce((a, b) => a + b, 0);
      total += p.total;
    }

    // Previous equivalent period (same length window immediately before this
    // one), so "vs previous Nd" deltas reflect real data instead of the
    // always-zero placeholder the demo-only path below left behind.
    const periodLen = dayKeys.length || days;
    const firstDayMs = new Date(dayKeys[0] + "T00:00:00Z").getTime();
    const prevDayKeys: string[] = [];
    for (let i = periodLen; i >= 1; i--) prevDayKeys.push(dateKey(firstDayMs - i * 86400000));
    const prevStartStr = prevDayKeys[0] + " 00:00:00";
    const prevEndStr = prevDayKeys[prevDayKeys.length - 1] + " 23:59:59";

    const prevCostRows = await clickhouse.query({
      query: `SELECT
          toStartOfDay(timestamp) AS day_ts,
          service,
          region,
          account_id,
          sum(cost_usd) AS cost
        FROM eventscale.resource_cost
        WHERE timestamp >= '${prevStartStr}' AND timestamp <= '${prevEndStr}'
        ${params.accountId ? `AND account_id = {accountId:String}` : ""}
        GROUP BY day_ts, service, region, account_id
        ORDER BY day_ts ASC`,
      query_params: params.accountId ? { accountId: params.accountId } : undefined,
      format: "JSONEachRow",
    }).then((r) => r.json() as Promise<Array<{ day_ts: string; service: string; region: string; account_id: string; cost: string }>>)
      .catch(() => []);

    const prevByDate: Record<string, Record<string, number>> = {};
    for (const r of prevCostRows) {
      const dKey = r.day_ts.slice(0, 10);
      prevByDate[dKey] = prevByDate[dKey] || {};
      const g = groupBy === "region" ? r.region
        : groupBy === "account" ? r.account_id
        : groupBy === "service" ? r.service
        : groupBy === "none" ? "total"
        : "unclassified";
      const amt = Number(r.cost) || 0;
      prevByDate[dKey][g] = (prevByDate[dKey][g] || 0) + amt;
      groupPrevTotals[g] = (groupPrevTotals[g] || 0) + amt;
    }
    prevDayKeys.forEach((dKey, i) => {
      const p = series[i];
      if (!p) return;
      const gmap = prevByDate[dKey] || {};
      p.previous = Object.values(gmap).reduce((a, b) => a + b, 0);
    });
  } else {
    // Fallback to real AWS Cost Explorer API prefetch
    const awsCostData = new Map<string, Array<{ date: string; amount: number; group?: string }>>();
    if (realAws.length) {
      const start = dayKeys[0];
      const endDate = new Date(new Date(dayKeys[dayKeys.length - 1] || now).getTime() + 86400000).toISOString().slice(0, 10);
      const serviceGroupKey = groupBy === "region" ? "REGION" : groupBy === "account" ? "ACCOUNT" : "SERVICE";

      await Promise.all(
        realAws.map(async (acc) => {
          try {
            const rows = await fetchAwsCost(acc.config, {
              start,
              end: endDate,
              granularity: "DAILY",
              metric: metric === "amortized" ? "AmortizedCost" : "UnblendedCost",
              groupBy: groupBy === "none" ? undefined : { key: serviceGroupKey },
            });
            awsCostData.set(acc.id, rows);
          } catch (err) {
            console.error("[cost] real AWS failed, falling back to demo:", err);
          }
        })
      );
    }

    for (const acc of activeAccounts) {
      const weights = serviceWeights(acc.provider);
      const dailyBase = accountBaseDaily(acc) * amortFactor;
      const services = Object.keys(weights);
      const groupLabel = acc.name;

      if (acc.provider === "aws" && awsCostData.has(acc.id)) {
        const byDate: Record<string, Record<string, number>> = {};
        for (const r of awsCostData.get(acc.id)!) {
          byDate[r.date] = byDate[r.date] || {};
          const g = r.group || "total";
          byDate[r.date][g] = (byDate[r.date][g] || 0) + r.amount;
        }
        for (const p of series) {
          const key = p.time.slice(0, 10);
          const gmap = byDate[key] || {};
          for (const [g, v] of Object.entries(gmap)) {
            const label = groupBy === "account" ? groupLabel : g;
            p.groups[label] = (p.groups[label] || 0) + v;
          }
          if (Object.keys(gmap).length) p.total += Object.values(gmap).reduce((a, b) => a + b, 0);
        }
        continue;
      }

      // --- DEMO / seeded path ---
      if (!isMockEnabled()) continue;
      if (granularity === "hourly") {
        const hourlyAvg = dailyBase / 24;
        for (const p of series) {
          const idx = Math.floor(new Date(p.time).getTime() / 3600000);
          let dayTotal = 0;
          for (const svc of services) {
            const w = weights[svc] * seeded(acc.id + ":" + svc).float(0.82, 1.18);
            const gkey = groupBy === "service" ? svc : groupBy === "account" ? groupLabel : groupBy === "region" ? "us-east-1" : groupBy === "team" || groupBy === "env" ? allocGroup(svc, groupBy) : "total";
            const v = hourlyResourceCost(acc.id + ":" + svc, idx, (hourlyAvg * 24 * w) / 730 * 24) * 24;
            p.groups[gkey] = (p.groups[gkey] || 0) + v;
            dayTotal += v;
          }
          p.total += dayTotal;
          const pIdx = idx - 24;
          let pTotal = 0;
          for (const svc of services) {
            const w = weights[svc];
            pTotal += hourlyResourceCost(acc.id + ":" + svc, pIdx, (hourlyAvg * 24 * w) / 730 * 24) * 24;
          }
          p.previous += pTotal;
        }
      } else {
        series.forEach((p) => {
          const rnd = seeded(acc.id + ":d:" + p.time.slice(0, 10));
          const dayFactor = rnd.float(0.85, 1.22);
          const dayTotal = dailyBase * dayFactor;
          p.total += dayTotal;
          const prevRnd = seeded(acc.id + ":d:" + p.time.slice(0, 10) + ":prev");
          p.previous += dailyBase * prevRnd.float(0.75, 1.1);
          total += dayTotal;

          for (const svc of services) {
            const svcRnd = seeded(acc.id + ":" + svc + ":" + p.time.slice(0, 10));
            const gkey =
              groupBy === "service" ? svc : groupBy === "account" ? groupLabel : groupBy === "region" ? pickRegion(svcRnd) : groupBy === "team" || groupBy === "env" ? allocGroup(svc, groupBy) : "total";
            const v = dayTotal * weights[svc] * svcRnd.float(0.88, 1.12);
            p.groups[gkey] = (p.groups[gkey] || 0) + v;
            groupTotals[gkey] = (groupTotals[gkey] || 0) + v;
            const pv = dailyBase * 0.9 * weights[svc] * svcRnd.float(0.8, 1.05);
            groupPrevTotals[gkey] = (groupPrevTotals[gkey] || 0) + pv;
          }
        });
        previousTotal = series.reduce((a, p) => a + p.previous, 0);
      }
    }
  }

  // Normalise change % per point.
  for (const p of series) {
    p.change = safeChangePct(p.total, p.previous);
  }

  // Recompute totals for daily granularity.
  if (granularity !== "hourly") {
    total = series.reduce((a, p) => a + p.total, 0);
    previousTotal = series.reduce((a, p) => a + p.previous, 0);
  }

  // Forecast.
  const awsForecastData = new Map<string, Array<{ date: string; amount: number }>>();
  if (doForecast && realAws.length) {
    await Promise.all(
      realAws.map(async (acc) => {
        try {
          awsForecastData.set(acc.id, await fetchAwsCostForecast(acc.config, 30));
        } catch {
          awsForecastData.set(acc.id, []);
        }
      })
    );
  }
  let forecastSeriesOut: Array<{ time: string; current: number }> = [];
  let forecastTotal = 0;
  if (doForecast) {
    const fcByTime = new Map<string, number>();
    for (const acc of activeAccounts) {
      const dailyBase = accountBaseDaily(acc) * amortFactor;
      if (acc.provider === "aws" && awsForecastData.has(acc.id)) {
        for (const f of awsForecastData.get(acc.id)!) {
          fcByTime.set(f.date, (fcByTime.get(f.date) || 0) + f.amount);
        }
        continue;
      }
      const seq = isMockEnabled() ? forecastSeries(acc.id, 30, dailyBase, seeded(acc.id + ":growth").float(1.5, 5)) : [];
      for (const f of seq) {
        const k = f.time.slice(0, 10);
        fcByTime.set(k, (fcByTime.get(k) || 0) + f.current);
      }
    }
    forecastSeriesOut = [...fcByTime.entries()].map(([time, current]) => ({ time, current }));
    forecastTotal = forecastSeriesOut.reduce((a, f) => a + f.current, 0);
    forecastSeriesOut.sort((a, b) => a.time.localeCompare(b.time));

    // Merge forecast into daily series.
    if (granularity !== "hourly") {
      const lastDay = series[series.length - 1]?.time;
      for (const f of forecastSeriesOut) {
        if (f.time <= (lastDay || "")) continue;
        series.push({ time: f.time, total: 0, previous: 0, change: 0, forecast: Math.round(f.current * 100) / 100, groups: {} });
      }
    }
  }

  // Aggregated groups with sparklines.
  const groups = Object.entries(groupTotals)
    .map(([key, v]) => {
      const prev = groupPrevTotals[key] || 0;
      return {
        key,
        total: Math.round(v * 100) / 100,
        changePct: safeChangePct(v, prev),
        share: total ? Math.round((v / total) * 1000) / 10 : 0,
        spark: groupSpark(key, series),
      };
    })
    .sort((a, b) => b.total - a.total);

  const changePct = safeChangePct(total, previousTotal);

  // Anomalies.
  const anomalies: Array<{ date: string; key: string; deviation: number; severity: string }> = [];
  if (groupBy === "service" && isMockEnabled()) {
    for (const g of groups.slice(0, 5)) {
      const an = trendAnomalies("cost:" + g.key, days, g.total / days);
      for (const a of an.slice(0, 3)) {
        anomalies.push({ date: a.date, key: g.key, deviation: a.deviation, severity: a.severity });
      }
    }
  }
  anomalies.sort((a, b) => b.deviation - a.deviation);

  const accountSummaries = activeAccounts.map((acc) => {
    const accTotal = isMockEnabled() ? Math.round(accountBaseDaily(acc) * amortFactor * days * 100) / 100 : 0;
    const accRunRate = isMockEnabled() ? Math.round(accountBaseDaily(acc) * amortFactor * 30 * 100) / 100 : 0;
    return {
      id: acc.id,
      name: acc.name,
      provider: acc.provider,
      status: acc.status,
      total: accTotal,
      monthlyRunRate: accRunRate,
      lastSyncAt: acc.lastSyncAt,
    };
  });

  const finalSeries = series.map((p) => ({
    time: p.time,
    total: Math.round(p.total * 100) / 100,
    previous: Math.round(p.previous * 100) / 100,
    change: p.change,
    forecast: p.forecast ?? undefined,
    groups: Object.fromEntries(Object.entries(p.groups).map(([k, v]) => [k, Math.round(v * 100) / 100])),
  }));

  return {
    meta: { generatedAt: new Date().toISOString(), granularity, metric, days, groupBy, currency: "USD", dataAsOf },
    total: Math.round(total * 100) / 100,
    previousTotal: Math.round(previousTotal * 100) / 100,
    changePct,
    dailyAverage: Math.round((total / days) * 100) / 100,
    forecastNext30: Math.round(forecastTotal * 100) / 100,
    accounts: accountSummaries,
    series: finalSeries,
    groups,
    anomalies,
  };
}

async function buildFromFocus(
  params: CostParams,
  days: number,
  granularity: string,
  metric: string,
  groupBy: string,
  doForecast: boolean
) {
  const { focusSeries } = await import("@/lib/focus");
  const gb = groupBy === "region" || groupBy === "account" ? groupBy : "service";
  const rows = await focusSeries(days * 2, gb);
  const now = Date.now();
  const dayKeys: string[] = [];
  for (let d = days - 1; d >= 0; d--) dayKeys.push(dateKey(now - d * 86400000));
  const prevStart = dateKey(now - days * 2 * 86400000);
  const periodStart = dayKeys[0];
  const series: Array<{ time: string; total: number; previous: number; change: number | null; groups: Record<string, number> }> = dayKeys.map((k) => ({ time: k, total: 0, previous: 0, change: 0, groups: {} as Record<string, number> }));
  const byDay = new Map(series.map((s) => [s.time, s]));
  const groupTotals: Record<string, number> = {};
  const groupPrevTotals: Record<string, number> = {};
  let total = 0;
  let previousTotal = 0;
  for (const r of rows) {
    const day = String(r.day).slice(0, 10);
    const g = r.group || "total";
    const v = Number(r.cost) || 0;
    if (day >= periodStart) {
      const p = byDay.get(day);
      if (p) {
        p.total += v;
        p.groups[g] = (p.groups[g] || 0) + v;
      }
      total += v;
      groupTotals[g] = (groupTotals[g] || 0) + v;
    } else if (day >= prevStart) {
      previousTotal += v;
      groupPrevTotals[g] = (groupPrevTotals[g] || 0) + v;
    }
  }
  for (const p of series) {
    p.change = safeChangePct(p.total, p.previous);
  }
  const dailyAvg = days ? total / days : 0;
  let forecastTotal = 0;
  const forecastSeriesOut: Array<{ time: string; current: number }> = [];
  if (doForecast) {
    for (let i = 1; i <= 30; i++) {
      const t = dateKey(now + i * 86400000);
      forecastSeriesOut.push({ time: t, current: dailyAvg });
      forecastTotal += dailyAvg;
      series.push({ time: t, total: 0, previous: 0, change: 0, groups: {}, forecast: Math.round(dailyAvg * 100) / 100 } as typeof series[0] & { forecast?: number });
    }
  }
  const groups = Object.entries(groupTotals)
    .map(([key, v]) => {
      const prev = groupPrevTotals[key] || 0;
      return {
        key,
        total: Math.round(v * 100) / 100,
        changePct: safeChangePct(v, prev),
        share: total ? Math.round((v / total) * 1000) / 10 : 0,
        spark: groupSpark(key, series),
      };
    })
    .sort((a, b) => b.total - a.total);
  const changePct = safeChangePct(total, previousTotal);
  void params;
  void granularity;
  void metric;
  void forecastSeriesOut;
  return {
    meta: { generatedAt: new Date().toISOString(), granularity, metric, days, groupBy, currency: "USD", source: "focus" },
    total: Math.round(total * 100) / 100,
    previousTotal: Math.round(previousTotal * 100) / 100,
    changePct,
    dailyAverage: Math.round(dailyAvg * 100) / 100,
    forecastNext30: Math.round(forecastTotal * 100) / 100,
    accounts: [],
    series: series.map((p) => ({
      time: p.time,
      total: Math.round(p.total * 100) / 100,
      previous: Math.round(p.previous * 100) / 100,
      change: p.change,
      forecast: (p as { forecast?: number }).forecast,
      groups: Object.fromEntries(Object.entries(p.groups).map(([k, v]) => [k, Math.round(v * 100) / 100])),
    })),
    groups,
    anomalies: [] as Array<{ date: string; key: string; deviation: number; severity: string }>,
  };
}

function pickRegion(rnd: { pick: <T>(a: T[]) => T }): string {
  const regions = Object.keys(REGION_WEIGHTS);
  return rnd.pick(regions);
}

function groupSpark(key: string, series: Array<{ groups: Record<string, number> }>): number[] {
  return series
    .filter((p) => p.groups && p.groups[key] != null)
    .slice(-14)
    .map((p) => Math.round(p.groups[key] * 100) / 100);
}
