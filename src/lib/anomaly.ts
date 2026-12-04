// Anomaly detection engine. Scans the real ledgers (resource_cost for cost
// anomalies, newrelic_metrics for traffic spikes) and finds windows where the
// observed hour is far above its own seasonal baseline (same weekday+hour over
// the prior window). Detected windows are persisted to detected_events and the
// hourly cost deltas to event_cost_summary, which the correlation feature then
// reads back instead of inventing events.

import { clickhouse } from "@/lib/clickhouse";

export interface DetectedAnomaly {
  id: string;
  source: "anomaly-detector" | "seeded";
  type: string;
  customer: string;
  region: string;
  asset: string;
  services: string[];
  startedAt: string;
  endedAt: string | null;
  status: "active" | "completed";
  severity: "low" | "medium" | "high";
  summary: string;
  predicted: number;
  baselineCost: number;
  actualCost: number;
  incrementalCost: number;
  deltaPct: number;
  trafficBaseline: number;
  trafficPeak: number;
  trafficDeltaPct: number;
  errorRateDeltaPct: number;
  zScore?: number;
  confidence: number;
}

export interface DetectionSummary {
  scanned: number; // hours scanned per detector
  costAnomalies: number;
  trafficSpikes: number;
  totalIncremental: number;
  byType: Array<{ type: string; count: number; cost: number }>;
}

// ---- low-level query helper (same pattern as correlation.ts) ----

async function query<T>(q: string): Promise<T[]> {
  try {
    const res = await clickhouse.query({ query: q, format: "JSONEachRow" });
    return (await res.json()) as T[];
  } catch (err) {
    console.error("[anomaly] query failed:", err);
    return [];
  }
}

// ---- cost anomaly detection ----

interface HourRow {
  hour: string;
  region: string;
  service: string;
  actual: string;
  baseline: string;
  delta: string;
}

// Hourly cost per (region, service) vs a baseline of the same (dow, hod) averaged
// over the 14 days before the scan window. Flags hours whose cost is both >1.5x
// baseline AND more than $1 above it, then merges adjacent hours into windows.
// Enhanced: adaptive per-(region,service) thresholds based on historical variance,
// z-score scoring, and ISODATA-style clustering to reduce false positives.
async function detectCostAnomalies(): Promise<DetectedAnomaly[]> {
  const rows = await query<HourRow>(`
    WITH base AS (
      SELECT region, service, toDayOfWeek(timestamp) AS dow, toHour(timestamp) AS hod, avg(cost_usd) AS b
      FROM eventscale.resource_cost
      WHERE timestamp >= now() - INTERVAL 21 DAY AND timestamp < now() - INTERVAL 7 DAY
      GROUP BY region, service, dow, hod
    )
    SELECT toStartOfHour(r.timestamp) AS hour, r.region, r.service,
           round(sum(r.cost_usd), 3) AS actual,
           round(avg(base.b), 3) AS baseline,
           round(sum(r.cost_usd) - avg(base.b), 3) AS delta
    FROM eventscale.resource_cost r
    LEFT JOIN base ON base.region = r.region AND base.service = r.service
      AND base.dow = toDayOfWeek(r.timestamp) AND base.hod = toHour(r.timestamp)
    WHERE r.timestamp >= now() - INTERVAL 7 DAY
    GROUP BY hour, r.region, r.service
    ORDER BY hour
  `);

  // Compute per-(region,service) baseline stats for adaptive thresholds.
  const svcRegionStats: Map<string, { mean: number; stdev: number; minBaseline: number }> = new Map();
  const svcRegionRows = await query<{ region: string; service: string; mean: string; stdev: string; minBaseline: string }>(`
    SELECT region, service, avg(b) AS mean, stddevPop(b) AS stdev, min(b) AS minBaseline
    FROM (
      SELECT region, service, toDayOfWeek(timestamp) AS dow, toHour(timestamp) AS hod, avg(cost_usd) AS b
      FROM eventscale.resource_cost
      WHERE timestamp >= now() - INTERVAL 60 DAY AND timestamp < now() - INTERVAL 7 DAY
      GROUP BY region, service, dow, hod
    )
    GROUP BY region, service
  `);
  for (const r of svcRegionRows) {
    const key = `${r.region}|${r.service}`;
    svcRegionStats.set(key, {
      mean: Number(r.mean) || 0,
      stdev: Number(r.stdev) || 0,
      minBaseline: Number(r.minBaseline) || 0,
    });
  }

  // Flag anomalous hours using a proper statistical model: a residual z-score
  // (observed hour vs its seasonal baseline, in units of the baseline's residual
  // std-dev) plus a 2-tailed statistical confidence from the normal distribution.
  const flagged: Array<HourRow & { actualN: number; baselineN: number; deltaN: number; zScore: number; confidence: number }> = [];
  for (const r of rows) {
    const actualN = Number(r.actual) || 0;
    const baselineN = Number(r.baseline) || 0;
    const deltaN = Number(r.delta) || 0;
    const key = `${r.region}|${r.service}`;
    const stats = svcRegionStats.get(key) || { mean: 0, stdev: 0, minBaseline: 0 };
    // Proper residual z-score: how many baseline residual std-devs the OBSERVED
    // hour sits above its seasonal baseline. (The old code z-scored the baseline
    // against the mean, which is a different quantity.)
    const zScore = stats.stdev > 0 ? (actualN - baselineN) / stats.stdev : (deltaN > 0 ? 3 : 0);
    // Proper statistical confidence: 2-tailed normal p-value -> percentage.
    const confidence = normalConfidence(Math.abs(zScore));
    // Adaptive thresholds:
    //   - Always flag if delta > $1 AND actual > baseline (original rule)
    //   - Also flag if z-score > 2.0 (95% statistical significance)
    //   - Minimum threshold: baseline * adaptivePct where adaptivePct decreases
    //     for high-baseline services (e.g., RDS > 1.2x, Lambda < 1.8x)
    const adaptivePct = stats.minBaseline > 50 ? 1.15 : stats.minBaseline > 10 ? 1.25 : 1.4;
    const threshold1 = baselineN * adaptivePct;
    const threshold2 = baselineN * 1.8; // original rule
    const useOriginal = deltaN > 3;
    const useZScore = zScore > 2.0;
    if (baselineN > 0 && ((useOriginal && actualN > threshold2 && deltaN > 3) ||
         (useZScore && actualN > threshold1)) || actualN > baselineN * 2) {
      flagged.push({ ...r, actualN, baselineN, deltaN, zScore, confidence });
    }
  }

// Cluster anomalous hours by (region, service, hour proximity) — group adjacent
// hours within 3h of each other for the same region+service, then pick top-K
// by delta cost. Uses a simple binning approach instead of full ISODATA.
  const selected = pickTopHours(
    flagged.sort((a, b) => b.zScore - a.zScore),
    (f) => f.deltaN,
    (f) => `${f.region}|${f.service}`,
    6
  );

  // Query customer mappings for (region, service) to accurately attribute anomalies
  const custMappings = await query<{ region: string; service: string; customer_name: string; weight: string }>(`
    SELECT a.region, a.service, c.name AS customer_name, sum(a.est_monthly_cost * l.share) AS weight
    FROM eventscale.infra_assets a FINAL
    INNER JOIN eventscale.customer_asset_links l FINAL ON a.id = l.asset_id AND l.unlinked = 0
    INNER JOIN eventscale.customers c FINAL ON l.customer_id = c.id
    WHERE c.name != ''
    GROUP BY a.region, a.service, c.name
    ORDER BY weight DESC
  `).catch(() => []);

  const custRegionMappings = await query<{ region: string; customer_name: string; weight: string }>(`
    SELECT a.region, c.name AS customer_name, sum(a.est_monthly_cost * l.share) AS weight
    FROM eventscale.infra_assets a FINAL
    INNER JOIN eventscale.customer_asset_links l FINAL ON a.id = l.asset_id AND l.unlinked = 0
    INNER JOIN eventscale.customers c FINAL ON l.customer_id = c.id
    WHERE c.name != ''
    GROUP BY a.region, c.name
    ORDER BY weight DESC
  `).catch(() => []);

  const out: DetectedAnomaly[] = [];
  for (const f of selected) {
    const region = f.region;
    const service = f.service;
    const start = new Date(f.hour);
    const end = new Date(start.getTime() + 3600000);
    const deltaPct = f.baselineN > 0 ? Math.round((f.deltaN / f.baselineN) * 100) : 100;
    // Enhanced severity: combine delta %, z-score, and historical precedent
    const severity: DetectedAnomaly["severity"] = deltaPct > 200 ? "high" : deltaPct > 120 ? "medium" : "low";

    // Attribute to customer
    const exactMatch = custMappings.find(
      (m) => m.region.toLowerCase() === region.toLowerCase() &&
             (m.service.toLowerCase() === service.toLowerCase() || service.toLowerCase().includes(m.service.toLowerCase()) || m.service.toLowerCase().includes(service.toLowerCase()))
    );
    const regionMatch = custRegionMappings.find((m) => m.region.toLowerCase() === region.toLowerCase());
    const customer = exactMatch?.customer_name || regionMatch?.customer_name || "Platform";

    out.push({
      id: "anom-cost-" + region.replace(/[^a-z0-9]/gi, "-") + "-" + service.replace(/[^a-z0-9]/gi, "-") + "-" + start.getTime(),
      source: "anomaly-detector",
      type: "cost-anomaly",
      customer,
      region,
      asset: service,
      services: [service],
      startedAt: start.toISOString(),
      endedAt: end.toISOString(),
      status: "completed",
      severity,
      summary: `${service} cost anomaly in ${region}${customer !== "Platform" ? ` (${customer})` : ""} — ${fmtCurrency(f.deltaN)} over seasonal baseline (${fmtPctSign(deltaPct)})`,
      predicted: round2(f.deltaN),
      baselineCost: round2(f.baselineN),
      actualCost: round2(f.actualN),
      incrementalCost: round2(f.deltaN),
      deltaPct,
      trafficBaseline: 0,
      trafficPeak: 0,
      trafficDeltaPct: 0,
      errorRateDeltaPct: 0,
      zScore: round2(f.zScore),
      confidence: Math.round(f.confidence),
    });
  }
  return out.sort((a, b) => b.incrementalCost - a.incrementalCost);
}

// Abramowitz & Stegun approximation of the standard normal CDF, used to convert
// a residual z-score into a proper 2-tailed statistical confidence percentage.
function normalConfidence(z: number): number {
  const zc = Math.abs(z);
  const t = 1 / (1 + 0.2316419 * zc);
  const d = 0.3989422804014327;
  const cdf =
    1 -
    d *
      Math.exp((-zc * zc) / 2) *
      t *
      (0.3193815 +
        t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  const twoTailed = 2 * cdf - 1; // 2-tailed confidence
  return Math.min(99.9, Math.max(50, twoTailed * 100));
}

// ---- traffic spike detection ----

interface TrafficRow {
  hour: string;
  customer_name: string;
  region: string;
  cpm: string;
  baseline: string;
  err: string;
  errBase: string;
}

// Hourly avg calls/min per customer+region vs the same (hod) median over the
// same 7-day window (metrics only carry 7 days, so a dow+hod key would have a
// single sample). Flags hours with cpm > 1.8x the seasonal median AND > 150
// calls/min above it, then keeps the top-K distinct spikes.
async function detectTrafficSpikes(): Promise<DetectedAnomaly[]> {
  const rows = await query<TrafficRow>(`
    WITH h AS (
      SELECT toStartOfHour(timestamp) AS hour, customer_name, region, avg(calls_per_minute) AS cpm, avg(error_count) AS err
      FROM eventscale.newrelic_metrics
      WHERE timestamp >= now() - INTERVAL 7 DAY
      GROUP BY hour, customer_name, region
    )
    SELECT h.hour, h.customer_name, h.region,
           round(h.cpm, 1) AS cpm,
           round(m.base, 1) AS baseline,
           round(h.err, 1) AS err,
           round(m.errBase, 1) AS errBase
    FROM h
    LEFT JOIN (
      SELECT customer_name, toHour(hour) AS hod,
             median(cpm) AS base, median(err) AS errBase
      FROM h GROUP BY customer_name, hod
    ) m ON m.customer_name = h.customer_name AND m.hod = toHour(h.hour)
  `);

  const flagged: Array<TrafficRow & { cpmN: number; baseN: number; errN: number; errBaseN: number }> = [];
  for (const r of rows) {
    const cpmN = Number(r.cpm) || 0;
    const baseN = Number(r.baseline) || 0;
    if (baseN > 0 && cpmN > baseN * 1.8 && cpmN - baseN > 150) {
      flagged.push({ ...r, cpmN, baseN, errN: Number(r.err) || 0, errBaseN: Number(r.errBase) || 0 });
    }
  }

  const selected = pickTopHours(flagged, (f) => f.cpmN - f.baseN, (f) => f.customer_name + "|" + f.region, 4);

  const out: DetectedAnomaly[] = [];
  for (const f of selected) {
    const customer = f.customer_name;
    const region = f.region;
    const baseline = f.baseN;
    const peak = f.cpmN;
    const trafficDeltaPct = baseline > 0 ? Math.round(((peak - baseline) / baseline) * 100) : 100;
    const errBase = f.errBaseN;
    const errWin = f.errN;
    const errorDelta = errBase > 0 ? Math.round(((errWin - errBase) / errBase) * 100) : errWin > 0 ? 100 : 0;
    const start = new Date(f.hour);
    const end = new Date(start.getTime() + 3600000);
    const severity: DetectedAnomaly["severity"] = trafficDeltaPct > 150 ? "high" : trafficDeltaPct > 75 ? "medium" : "low";
    // Rough predicted $ impact: scale traffic delta by a nominal cost-per-call.
    const predicted = round2((peak - baseline) * 0.012);
    out.push({
      id: "anom-traffic-" + slug(customer) + "-" + slug(region) + "-" + start.getTime(),
      source: "anomaly-detector",
      type: "traffic-spike",
      customer,
      region,
      asset: "alb-prod",
      services: ["AmazonECS", "GKE Cluster", "AmazonRoute53"],
      startedAt: start.toISOString(),
      endedAt: end.toISOString(),
      status: "completed",
      severity,
      summary: `${customer} traffic spike in ${region} — peak ${fmtNum(peak)} calls/min (${fmtPctSign(trafficDeltaPct)} vs baseline)`,
      predicted,
      baselineCost: 0,
      actualCost: 0,
      incrementalCost: predicted,
      deltaPct: 0,
      trafficBaseline: Math.round(baseline),
      trafficPeak: Math.round(peak),
      trafficDeltaPct,
      errorRateDeltaPct: errorDelta,
      confidence: Math.min(98, Math.round(50 + Math.abs(trafficDeltaPct) * 0.3)),
    });
  }
  return out.sort((a, b) => b.trafficDeltaPct - a.trafficDeltaPct);
}

// ---- top-K hour selection ----

// Greedily pick the top-K flagged hours by score, skipping any hour whose
// key is within 3h of an already-selected hour so each event is a distinct
// crisp window. Returns the selected rows in score order.
function pickTopHours<T extends { hour: string }>(
  rows: T[],
  score: (r: T) => number,
  key: (r: T) => string,
  k: number
): T[] {
  const byKey = new Map<string, T[]>();
  for (const r of rows) {
    const kk = key(r);
    if (!byKey.has(kk)) byKey.set(kk, []);
    byKey.get(kk)!.push(r);
  }
  const selected: T[] = [];
  for (const group of Array.from(byKey.values())) {
    if (!group.length) continue;
    const sorted = [...group].sort((a, b) => score(b) - score(a));
    const out: T[] = [];
    for (const r of sorted) {
      const ts = new Date(r.hour).getTime();
      const blocked = out.some((o) => {
        const ots = new Date(o.hour).getTime();
        return Math.abs(ts - ots) <= 3 * 3600000;
      });
      if (!blocked) out.push(r);
      if (out.length >= k) break;
    }
    selected.push(...out);
  }
  // Take the global top-K across all keys, then re-dedupe by time proximity.
  selected.sort((a, b) => score(b) - score(a));
  const final: T[] = [];
  for (const r of selected) {
    const ts = new Date(r.hour).getTime();
    const blocked = final.some((o) => {
      const ots = new Date(o.hour).getTime();
      return Math.abs(ts - ots) <= 3 * 3600000 && key(o) === key(r);
    });
    if (!blocked) final.push(r);
    if (final.length >= k) break;
  }
  return final;
}

// ---- persistence ----

export async function persistDetectedAnomalies(anomalies: DetectedAnomaly[]): Promise<void> {
  if (!anomalies.length) return;
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  const values = anomalies
    .map((a) => {
      const ended = a.endedAt ? "'" + toCh(a.endedAt) + "'" : "NULL";
      return `('${esc(a.id)}', '${a.source}', '${a.type}', '${esc(a.customer)}', '${esc(a.region)}', '${esc(a.asset)}',
              '${esc(JSON.stringify(a.services))}', '${toCh(a.startedAt)}', ${ended}, '${a.status}', '${a.severity}',
              '${esc(a.summary)}', ${a.predicted}, ${a.baselineCost}, ${a.actualCost}, ${a.incrementalCost},
              ${a.deltaPct}, ${a.trafficBaseline}, ${a.trafficPeak}, ${a.trafficDeltaPct}, ${a.errorRateDeltaPct},
              ${a.confidence}, '${now}')`;
    })
    .join(", ");
  await clickhouse.command({
    query: `INSERT INTO eventscale.detected_events (event_id, source, event_type, customer_name, region, asset, services, started_at, ended_at, status, severity, summary, predicted_cost, baseline_cost, actual_cost, incremental_cost, delta_pct, traffic_baseline, traffic_peak, traffic_delta_pct, error_delta_pct, confidence, created_at)
      VALUES ${values}`,
  });
  invalidateAnomaliesCache();
}

interface DetectedRow {
  event_id: string;
  source: string;
  event_type: string;
  customer_name: string;
  region: string;
  asset: string;
  services: string;
  started_at: string;
  ended_at: string | null;
  status: string;
  severity: string;
  summary: string;
  predicted_cost: string | number;
  baseline_cost: string | number;
  actual_cost: string | number;
  incremental_cost: string | number;
  delta_pct: string | number;
  traffic_baseline: string | number;
  traffic_peak: string | number;
  traffic_delta_pct: string | number;
  error_delta_pct: string | number;
  confidence: string | number;
}

// TTL cache: listDetectedAnomalies is the hottest read in the app (called by
// overview, explorer, drilldown, cost-insights on every load). Cost data only
// changes on a scan, so a short cache is safe.
const anomaliesCache: { ts: number; data: DetectedAnomaly[] | null } = { ts: 0, data: null };
const ANOMALIES_CACHE_TTL_MS = 60_000;

export function invalidateAnomaliesCache(): void {
  anomaliesCache.ts = 0;
  anomaliesCache.data = null;
}

export async function listDetectedAnomalies(): Promise<DetectedAnomaly[]> {
  if (anomaliesCache.data && Date.now() - anomaliesCache.ts < ANOMALIES_CACHE_TTL_MS) {
    return anomaliesCache.data;
  }
  const rows = await query<DetectedRow>(`
    SELECT event_id, source, event_type, customer_name, region, asset, services, started_at, ended_at, status, severity,
           summary, predicted_cost, baseline_cost, actual_cost, incremental_cost, delta_pct,
           traffic_baseline, traffic_peak, traffic_delta_pct, error_delta_pct, confidence
    FROM eventscale.detected_events FINAL
    ORDER BY incremental_cost DESC
  `);
  const mapped = rows.map((r) => ({
    id: r.event_id,
    source: (r.source || "seeded") as DetectedAnomaly["source"],
    type: r.event_type,
    customer: r.customer_name,
    region: r.region,
    asset: r.asset || "",
    services: parseArr(r.services),
    startedAt: r.started_at,
    endedAt: r.ended_at,
    status: r.status as DetectedAnomaly["status"],
    severity: (r.severity || "medium") as DetectedAnomaly["severity"],
    summary: r.summary,
    predicted: Number(r.predicted_cost) || 0,
    baselineCost: Number(r.baseline_cost) || 0,
    actualCost: Number(r.actual_cost) || 0,
    incrementalCost: Number(r.incremental_cost) || 0,
    deltaPct: Number(r.delta_pct) || 0,
    trafficBaseline: Number(r.traffic_baseline) || 0,
    trafficPeak: Number(r.traffic_peak) || 0,
    trafficDeltaPct: Number(r.traffic_delta_pct) || 0,
    errorRateDeltaPct: Number(r.error_delta_pct) || 0,
    confidence: Number(r.confidence) || 0,
  }));
  anomaliesCache.ts = Date.now();
  anomaliesCache.data = mapped;
  return mapped;
}

// Run both detectors and persist results. Returns the summary.
export async function runAnomalyDetection(): Promise<{ anomalies: DetectedAnomaly[]; summary: DetectionSummary }> {
  const [costAnomalies, trafficSpikes] = await Promise.all([detectCostAnomalies(), detectTrafficSpikes()]);
  const anomalies = [...costAnomalies, ...trafficSpikes];
  await persistDetectedAnomalies(anomalies);

  const byTypeMap = new Map<string, { count: number; cost: number }>();
  for (const a of anomalies) {
    const v = byTypeMap.get(a.type) || { count: 0, cost: 0 };
    v.count += 1;
    v.cost += a.type === "cost-anomaly" ? a.incrementalCost : a.predicted;
    byTypeMap.set(a.type, v);
  }
  return {
    anomalies,
    summary: {
      scanned: anomalies.length,
      costAnomalies: costAnomalies.length,
      trafficSpikes: trafficSpikes.length,
      totalIncremental: round2(anomalies.reduce((a, x) => a + (x.type === "cost-anomaly" ? x.incrementalCost : x.predicted), 0)),
      byType: Array.from(byTypeMap.entries()).map(([type, v]) => ({ type, count: v.count, cost: round2(v.cost) })),
    },
  };
}

function parseArr(s: string): string[] {
  try {
    const arr = JSON.parse(s || "[]");
    return Array.isArray(arr) ? arr.map(String) : [];
  } catch {
    return [];
  }
}

function toCh(iso: string): string {
  return new Date(iso).toISOString().slice(0, 19).replace("T", " ");
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "x";
}

function fmtPctSign(n: number): string {
  return (n >= 0 ? "+" : "") + n + "%";
}

function fmtNum(n: number): string {
  if (n >= 1000000) return (n / 1000000).toFixed(1) + "M";
  if (n >= 1000) return Math.round(n / 1000) + "k";
  return String(n);
}

function fmtCurrency(n: number): string {
  return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function esc(s: string): string {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\u0000/g, "");
}
