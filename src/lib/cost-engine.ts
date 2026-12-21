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

function chDateTime(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

export interface CostParams {
  accountId?: string;
  days?: number;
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
  const days = Math.min(90, Math.max(1, params.days || 30));
  const granularity = params.granularity || "daily";
  const metric = params.metric || "amortized";
  const groupBy = params.groupBy || "service";
  const doForecast = params.forecast !== false;

  const accounts: ProviderAccount[] = params.accountId
    ? ([await getAccount(params.accountId, true)].filter(Boolean) as ProviderAccount[])
    : await listAccounts(true);

  const { focusHasData } = await import("@/lib/focus");
  if (granularity !== "hourly" && (await focusHasData())) {
    return buildFromFocus(params, days, granularity, metric, groupBy, doForecast);
  }

  const activeAccounts = accounts.filter((a) => a.provider !== "newrelic");
  const amortFactor = metric === "amortized" ? 0.955 : 1;
  const now = Date.now();

  type GroupMap = Record<string, number>;
  const series: Array<{ time: string; total: number; previous: number; change: number; forecast?: number; groups: GroupMap }> = [];
  const groupTotals: Record<string, number> = {};
  const groupPrevTotals: Record<string, number> = {};
  let total = 0;
  let previousTotal = 0;

  const dayKeys: string[] = [];
  for (let d = days - 1; d >= 0; d--) dayKeys.push(dateKey(now - d * 86400000));

  // Hourly view comes from the real hourly resource_cost ledger, covering the
  // selected window (days x 24 buckets) anchored at the newest ledger hour.
  // This preserves both the region/service/account grouping and true hourly
  // variation instead of multiplying a daily Cost Explorer row across hours.
  let hourlyLedgerLoaded = false;
  const hourlyFallbackHours = Math.min(72, Math.max(24, days <= 3 ? 48 : 24));
  if (granularity === "hourly") {
    try {
      const { clickhouse } = await import("@/lib/clickhouse");
      const maxRes = await clickhouse.query({
        query: `SELECT toStartOfHour(max(timestamp)) AS max_hour
                FROM eventscale.resource_cost
                ${params.accountId ? "WHERE account_id = {accountId:String}" : ""}`,
        query_params: params.accountId ? { accountId: params.accountId } : undefined,
        format: "JSONEachRow",
      });
      const maxRows = (await maxRes.json()) as Array<{ max_hour: string | null }>;
      const maxHourRaw = maxRows[0]?.max_hour || "";
      const maxHourMs = maxHourRaw ? new Date(String(maxHourRaw).replace(" ", "T") + "Z").getTime() : NaN;
      if (Number.isFinite(maxHourMs) && maxHourMs > 0) {
        const ledgerHours = Math.min(24 * 90, days * 24);
        const anchorHourMs = Math.floor(maxHourMs / 3600000) * 3600000;
        const startHourMs = anchorHourMs - (ledgerHours - 1) * 3600000;
        const fetchStartMs = startHourMs - ledgerHours * 3600000;
        const endHourMs = anchorHourMs + 3600000;
        const res = await clickhouse.query({
          query: `SELECT toStartOfHour(timestamp) AS hour,
                         region, service, account_id,
                         sum(cost_usd) AS cost
                  FROM eventscale.resource_cost
                  WHERE timestamp >= {from:String} AND timestamp < {to:String}
                    ${params.accountId ? "AND account_id = {accountId:String}" : ""}
                  GROUP BY hour, region, service, account_id
                  ORDER BY hour`,
          query_params: {
            from: chDateTime(fetchStartMs),
            to: chDateTime(endHourMs),
            ...(params.accountId ? { accountId: params.accountId } : {}),
          },
          format: "JSONEachRow",
        });
        const ledgerRows = (await res.json()) as Array<{
          hour: string;
          region: string;
          service: string;
          account_id: string;
          cost: string;
        }>;
        if (ledgerRows.length > 0) {
          hourlyLedgerLoaded = true;
          const accountLabels = new Map(activeAccounts.map((a) => [a.id, a.name]));
          const byHour = new Map<number, Record<string, number>>();
          for (const r of ledgerRows) {
            const hm = new Date(String(r.hour).replace(" ", "T") + "Z").getTime();
            if (!Number.isFinite(hm)) continue;
            const key =
              groupBy === "region"
                ? r.region || "global"
                : groupBy === "account"
                  ? accountLabels.get(r.account_id) || r.account_id || "unknown"
                  : groupBy === "service"
                    ? r.service || "unknown"
                    : groupBy === "none"
                      ? "total"
                      : "unclassified";
            const bucket = byHour.get(hm) || {};
            bucket[key] = (bucket[key] || 0) + (Number(r.cost) || 0);
            byHour.set(hm, bucket);
          }
          for (let h = 0; h < ledgerHours; h++) {
            const tMs = startHourMs + h * 3600000;
            const cur = byHour.get(tMs) || {};
            const prev = byHour.get(tMs - ledgerHours * 3600000) || {};
            const groups: GroupMap = {};
            let pTotal = 0;
            for (const [key, v] of Object.entries(cur)) {
              if (!v) continue;
              groups[key] = v;
              pTotal += v;
              groupTotals[key] = (groupTotals[key] || 0) + v;
            }
            let pPrevious = 0;
            for (const [key, v] of Object.entries(prev)) {
              pPrevious += v;
              groupPrevTotals[key] = (groupPrevTotals[key] || 0) + v;
            }
            series.push({ time: new Date(tMs).toISOString(), total: pTotal, previous: pPrevious, change: 0, groups });
            total += pTotal;
            previousTotal += pPrevious;
          }
        }
      }
    } catch (err) {
      console.error("[cost] hourly ledger query failed:", err);
    }
  }

  // Initialise fallback series skeleton when the hourly ledger was unavailable.
  if (!hourlyLedgerLoaded) {
    if (granularity === "hourly") {
      const anchorHourMs = Math.floor(now / 3600000) * 3600000;
      for (let i = hourlyFallbackHours - 1; i >= 0; i--) {
        const t = anchorHourMs - i * 3600000;
        series.push({ time: new Date(t).toISOString(), total: 0, previous: 0, change: 0, groups: {} });
      }
    } else {
      for (const k of dayKeys) series.push({ time: k, total: 0, previous: 0, change: 0, groups: {} });
    }
  }

  // Pre-fetch real AWS Cost Explorer data concurrently per provider group
  // instead of awaiting each account sequentially. Skipped when hourly data
  // already came from the ClickHouse ledger.
  const realAws = activeAccounts.filter((a) => a.provider === "aws" && isAwsConfigured(a.config));
  const awsCostData = new Map<string, Array<{ date: string; amount: number; group?: string }>>();
  if (!hourlyLedgerLoaded && realAws.length) {
    const isHourlyFallback = granularity === "hourly";
    const seriesStart = series[0]?.time ? new Date(series[0].time) : new Date(now - 86400000);
    const seriesEnd = series.length ? new Date(new Date(series[series.length - 1].time).getTime() + 3600000) : new Date(now + 3600000);
    const start = isHourlyFallback
      ? seriesStart.toISOString()
      : dayKeys[0];
    const endDate = isHourlyFallback
      ? seriesEnd.toISOString()
      : new Date(now + 86400000).toISOString().slice(0, 10);
    const serviceGroupKey = groupBy === "region" ? "REGION" : groupBy === "account" ? "ACCOUNT" : "SERVICE";

    await Promise.all(
      realAws.map(async (acc) => {
        try {
          const rows = await fetchAwsCost(acc.config, {
            start,
            end: endDate,
            granularity: isHourlyFallback ? "HOURLY" : "DAILY",
            metric: metric === "amortized" ? "AmortizedCost" : "UnblendedCost",
            groupBy: groupBy === "none" ? undefined : { key: serviceGroupKey },
          });
          if (rows.length > 0) {
            awsCostData.set(acc.id, rows);
          }
        } catch (err) {
          console.error("[cost] real AWS failed:", err);
        }
      })
    );

    // If AWS rejected the hourly request, fall back to daily rows for the
    // same days and spread each day across its 24 hourly buckets.
    if (isHourlyFallback) {
      const missing = realAws.filter((acc) => !awsCostData.has(acc.id));
      if (missing.length) {
        const startDay = dateKey(seriesStart.getTime());
        const endDay = new Date(seriesEnd.getTime() + 86400000).toISOString().slice(0, 10);
        await Promise.all(
          missing.map(async (acc) => {
            try {
              const rows = await fetchAwsCost(acc.config, {
                start: startDay,
                end: endDay,
                granularity: "DAILY",
                metric: metric === "amortized" ? "AmortizedCost" : "UnblendedCost",
                groupBy: groupBy === "none" ? undefined : { key: serviceGroupKey },
              });
              if (rows.length > 0) awsCostData.set(acc.id, rows);
            } catch (err) {
              console.error("[cost] real AWS daily fallback failed:", err);
            }
          })
        );
      }
    }
  }

  if (!hourlyLedgerLoaded) {
    for (const acc of activeAccounts) {
      const weights = serviceWeights(acc.provider);
      const dailyBase = accountBaseDaily(acc) * amortFactor;
      const services = Object.keys(weights);
      const groupLabel = acc.name;

      if (acc.provider === "aws" && awsCostData.has(acc.id)) {
        // --- REAL AWS Cost Explorer path ---
        const isHourlyData = awsCostData.get(acc.id)!.some((r) => String(r.date).includes("T"));
        const byDate: Record<string, Record<string, number>> = {};
        for (const r of awsCostData.get(acc.id)!) {
          const dateOrHour = String(r.date);
          const bucket = isHourlyData ? new Date(dateOrHour).toISOString().slice(0, 13) : dateOrHour.slice(0, 10);
          byDate[bucket] = byDate[bucket] || {};
          const g = r.group || "total";
          byDate[bucket][g] = (byDate[bucket][g] || 0) + r.amount;
        }
        for (const p of series) {
          const key = granularity === "hourly" && isHourlyData ? p.time.slice(0, 13) : p.time.slice(0, 10);
          const gmap = byDate[key] || {};
          const divisor = granularity === "hourly" && !isHourlyData ? 24 : 1;
          let pointTotal = 0;
          for (const [g, v] of Object.entries(gmap)) {
            const label = groupBy === "account" ? groupLabel : g;
            const value = v / divisor;
            p.groups[label] = (p.groups[label] || 0) + value;
            groupTotals[label] = (groupTotals[label] || 0) + value;
            pointTotal += value;
          }
          p.total = pointTotal;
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
            groupTotals[gkey] = (groupTotals[gkey] || 0) + v;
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
      }
    }
  }

  // Normalise change % per point.
  for (const p of series) {
    p.change = p.previous ? Math.round(((p.total - p.previous) / p.previous) * 1000) / 10 : 0;
  }

  // Totals always reconcile to the displayed series.
  total = series.reduce((a, p) => a + p.total, 0);
  previousTotal = series.reduce((a, p) => a + p.previous, 0);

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
        changePct: prev ? Math.round(((v - prev) / prev) * 1000) / 10 : 0,
        share: total ? Math.round((v / total) * 1000) / 10 : 0,
        spark: groupSpark(key, series),
      };
    })
    .sort((a, b) => b.total - a.total);

  const changePct = previousTotal ? Math.round(((total - previousTotal) / previousTotal) * 1000) / 10 : 0;

  // Anomalies.
  const anomalies: Array<{ date: string; key: string; deviation: number; severity: string }> = [];
  if (groupBy === "service") {
    if (isMockEnabled()) {
      for (const g of groups.slice(0, 5)) {
        const an = trendAnomalies("cost:" + g.key, days, g.total / days);
        for (const a of an.slice(0, 3)) {
          anomalies.push({ date: a.date, key: g.key, deviation: a.deviation, severity: a.severity });
        }
      }
    } else {
      const currentPoints = series.filter(
        (p) => p.forecast == null && p.groups && Object.keys(p.groups).length > 0 && p.total > 0
      );
      for (const g of groups.slice(0, 12)) {
        const values = currentPoints
          .map((p) => ({ date: p.time, value: Number(p.groups[g.key]) || 0 }))
          .filter((v) => v.value > 0);
        if (values.length < 7) continue;
        const sorted = values.map((v) => v.value).sort((a, b) => a - b);
        const median = sorted[Math.floor(sorted.length / 2)];
        if (!(median > 0)) continue;
        for (const v of values) {
          const deviation = Math.round(((v.value - median) / median) * 1000) / 10;
          if (deviation >= 25) {
            anomalies.push({
              date: v.date,
              key: g.key,
              deviation,
              severity: deviation >= 100 ? "high" : deviation >= 50 ? "medium" : "low",
            });
          }
        }
      }
      anomalies.sort((a, b) => b.deviation - a.deviation);
      if (anomalies.length > 12) anomalies.splice(12);
    }
  }
  if (isMockEnabled()) anomalies.sort((a, b) => b.deviation - a.deviation);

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

  const averageDays = granularity === "hourly" && !hourlyLedgerLoaded ? Math.max(1, hourlyFallbackHours / 24) : days;
  return {
    meta: { generatedAt: new Date().toISOString(), granularity, metric, days, groupBy, currency: "USD" },
    total: Math.round(total * 100) / 100,
    previousTotal: Math.round(previousTotal * 100) / 100,
    changePct,
    dailyAverage: Math.round((total / Math.max(1, averageDays)) * 100) / 100,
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
  const series = dayKeys.map((k) => ({ time: k, total: 0, previous: 0, change: 0, groups: {} as Record<string, number> }));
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
    p.change = p.previous ? 0 : 0;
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
        changePct: prev ? Math.round(((v - prev) / prev) * 1000) / 10 : 0,
        share: total ? Math.round((v / total) * 1000) / 10 : 0,
        spark: groupSpark(key, series),
      };
    })
    .sort((a, b) => b.total - a.total);
  const changePct = previousTotal ? Math.round(((total - previousTotal) / previousTotal) * 1000) / 10 : 0;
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
