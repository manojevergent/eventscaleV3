import { clickhouse, chSelect } from "@/lib/clickhouse";
import { listPlannedEvents, type PlannedEvent } from "@/lib/calendar";
import { hourlyAccountCost, hourlyRegionalCost, chTime, chTimeToMs, round2 } from "@/lib/attributed-cost";
import { hoursInMonth, hourlyRateFor } from "@/lib/instance-catalog";

export interface EventCostAnalysis {
  eventId: string;
  customer: string;
  eventSummary: string;
  windowStart: string;
  windowEnd: string;
  preBufferHours: number;
  postBufferHours: number;
  /** Total measured ledger cost across the window. Ties to the Cost Explorer. */
  totalCostUsd: number;
  /** Cost above the account's normal running rate, summed over the window. */
  incrementalCostUsd: number;
  /** Cost the window would have cost at the baseline run rate. */
  baselineCostUsd: number;
  /** Actual spend covered by baseline: Σ min(actual hourly cost, baseline). */
  baselineCoveredCostUsd: number;
  /** Potential baseline (hourly baseline × window hours) not used because actual spend was lower. */
  unusedBaselineUsd: number;
  /** Normal running capacity for this account, $/hr, from the ledger lookback. */
  hourlyBaselineUsd: number;
  /** True when the baseline was manually set rather than auto-calculated. */
  baselineIsManual: boolean;
  /** Highest hourly cost observed inside the window - the scaled capacity. */
  hourlyScaledUsd: number;
  /** hourlyScaledUsd - hourlyBaselineUsd */
  hourlyIncrementalUsd: number;
  /** Mean measured $/hr across the window. */
  hourlyMeanUsd: number;
  /** Instance-equivalents at the blended $/hr, for the capacity framing. */
  baselineInstances: number;
  scaledInstances: number;
  incrementalInstances: number;
  /** Blended $/hr per instance-equivalent used to derive the counts above. */
  ratePerInstanceUsd: number;
  mapped: boolean;
  mappedAssetsCount: number;
  monthlyFleetSpend: number;
  /** Hours in the calendar month the window starts in: 672 / 696 / 720 / 744. */
  monthHours: number;
  /** Buffered window length in hours (event duration + pre + post). */
  windowHours: number;
  /** Whether the window is finished, so its cost is measured rather than estimated. */
  completed: boolean;
  costSource: "ledger-measured" | "no-ledger" | "unmapped" | "fleet-estimated";
  servicesBreakdown: Array<{ service: string; costUsd: number; sharePct: number; monthlyUsd?: number; hourlyUsd?: number; windowUsd?: number; assetCount?: number }>;
  mappedAssets?: Array<{ name: string; resourceId: string; service: string; region: string; resourceType: string; spend: number; hourlyUsd?: number; windowUsd?: number }>;
  /** Compatibility aliases used by the event-insights panel. */
  actualCostUsd?: number;
  dailyAvgUsd?: number;
  manualBaselineDailyUsd?: number | null;
  manualBaselineApplied?: boolean;
  hourly?: Array<{ hour: string; cost: number }>;
  hoursWithData?: number;
  coveragePct?: number;
  wasScaled?: boolean;
  hasData?: boolean;
  hasAssets?: boolean;
  trafficSource: "newrelic-live" | "clickhouse-ledger" | "estimated";
  customerEndpoints?: number;
  trafficStats: {
    expected: number;
    min: number;
    avg: number;
    maxPeak: number;
    vsExpectedPct: number;
    avgResponseMs: number;
    peakP95Ms: number;
    peakP99Ms: number;
  };
}

/** Hours of history used to establish "normal running" cost for a customer. */
const BASELINE_LOOKBACK_HOURS = 14 * 24;

/** Hourly cost series for one window, measured against the customer's baseline. */
interface WindowCost {
  /** Total measured cost across the window (identical to the Cost Explorer). */
  totalCostUsd: number;
  /** Cost above baseline, summed per hour. */
  incrementalCostUsd: number;
  baselineCostUsd: number;
  /** Actual spend covered by baseline: Σ min(actual hourly cost, baseline). */
  baselineCoveredCostUsd: number;
  /** Potential baseline not used because actual spend was lower. */
  unusedBaselineUsd: number;
  hourlyBaselineUsd: number;
  hourlyScaledUsd: number;
  hourlyMeanUsd: number;
  byService: Map<string, number>;
  hoursObserved: number;
  hourly: Array<{ hour: string; cost: number }>;
}

/**
 * Measure one window against the real cost ledger.
 *
 * When `region` is supplied the cost and baseline are both scoped to that
 * region, so a Sony ap-south-1 event is not measured against a baseline that
 * includes us-east-1 / eu-west-1 spend. Without a region the query falls back
 * to account-wide totals (original behaviour).
 */
export async function measureWindow(startMs: number, endMs: number, region?: string, manualBaselineHourlyUsd?: number): Promise<WindowCost> {
  const empty: WindowCost = {
    totalCostUsd: 0,
    incrementalCostUsd: 0,
    baselineCostUsd: 0,
    baselineCoveredCostUsd: 0,
    unusedBaselineUsd: 0,
    hourlyBaselineUsd: 0,
    hourlyScaledUsd: 0,
    hourlyMeanUsd: 0,
    byService: new Map(),
    hoursObserved: 0,
    hourly: [],
  };

  const fetchSeries = region
    ? (from: number, to: number) => hourlyRegionalCost(region, from, to)
    : (from: number, to: number) => hourlyAccountCost(from, to);

  const serviceParams = region
    ? { region, from: chTime(startMs), to: chTime(endMs) }
    : { from: chTime(startMs), to: chTime(endMs) };
  const serviceWhere = region
    ? "region = {region:String} AND timestamp >= {from:String} AND timestamp < {to:String}"
    : "timestamp >= {from:String} AND timestamp < {to:String}";

  let [windowRows, baselineRows, serviceRows] = await Promise.all([
    fetchSeries(startMs, endMs),
    // Skip the 14-day lookback when a manual baseline is provided — saves one query.
    manualBaselineHourlyUsd != null ? Promise.resolve([]) : fetchSeries(startMs - BASELINE_LOOKBACK_HOURS * 3600000, startMs),
    chSelect<{ service: string; cost: string }>(
      `SELECT service, sum(cost_usd) AS cost
       FROM eventscale.resource_cost
       WHERE ${serviceWhere}
       GROUP BY service`,
      serviceParams
    ),
  ]);

  if (region && !windowRows.length) {
    // Legacy/invalid event region or region with no ledger rows: fall back to
    // the account-wide series so the window still reconciles with the ledger.
    [windowRows, baselineRows, serviceRows] = await Promise.all([
      hourlyAccountCost(startMs, endMs),
      manualBaselineHourlyUsd != null ? Promise.resolve([]) : hourlyAccountCost(startMs - BASELINE_LOOKBACK_HOURS * 3600000, startMs),
      chSelect<{ service: string; cost: string }>(
        `SELECT service, sum(cost_usd) AS cost
         FROM eventscale.resource_cost
         WHERE timestamp >= {from:String} AND timestamp < {to:String}
         GROUP BY service`,
        { from: chTime(startMs), to: chTime(endMs) }
      ),
    ]);
  }

  if (!windowRows.length) return empty;

  const hourly = new Map<number, number>();
  for (const r of windowRows) hourly.set(chTimeToMs(r.hour), (hourly.get(chTimeToMs(r.hour)) || 0) + r.cost);

  const byService = new Map<string, number>();
  for (const r of serviceRows) {
    const cost = Number(r.cost) || 0;
    if (cost > 0) byService.set(r.service, (byService.get(r.service) || 0) + cost);
  }

  const baselineHours = Array.from(baselineByHour(baselineRows).values()).sort((a, b) => a - b);
  // Manual override takes precedence; otherwise fall back to 14-day median.
  const hourlyBaselineUsd = manualBaselineHourlyUsd ?? (baselineHours.length ? median(baselineHours) : 0);

  let incrementalCostUsd = 0;
  let baselineCoveredCostUsd = 0;
  let peak = 0;
  let totalCostUsd = 0;
  for (const cost of hourly.values()) {
    totalCostUsd += cost;
    if (cost > peak) peak = cost;
    // Split each hour: actual = baseline-covered + above-baseline increment.
    baselineCoveredCostUsd += Math.min(cost, hourlyBaselineUsd);
    if (cost > hourlyBaselineUsd) incrementalCostUsd += cost - hourlyBaselineUsd;
  }

  const hoursObserved = hourly.size;
  const windowHours = Math.max(1, (endMs - startMs) / 3600000);
  const baselineCostUsd = hourlyBaselineUsd * windowHours;

  return {
    totalCostUsd,
    incrementalCostUsd,
    baselineCostUsd,
    baselineCoveredCostUsd,
    unusedBaselineUsd: Math.max(0, baselineCostUsd - baselineCoveredCostUsd),
    hourlyBaselineUsd,
    hourlyScaledUsd: peak,
    hourlyMeanUsd: totalCostUsd / windowHours,
    byService,
    hoursObserved,
    hourly: Array.from(hourly.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([ms, cost]) => ({ hour: new Date(ms).toISOString(), cost: round2(cost) })),
  };
}

function baselineByHour(rows: Array<{ hour: string; cost: number }>): Map<number, number> {
  const out = new Map<number, number>();
  for (const r of rows) {
    const ms = chTimeToMs(r.hour);
    out.set(ms, (out.get(ms) || 0) + r.cost);
  }
  return out;
}

function median(sortedAsc: number[]): number {
  if (!sortedAsc.length) return 0;
  const mid = Math.floor(sortedAsc.length / 2);
  return sortedAsc.length % 2 ? sortedAsc[mid] : (sortedAsc[mid - 1] + sortedAsc[mid]) / 2;
}

/** Blended $/hr per instance-equivalent across the account's EC2 assets. */
async function blendedRatePerInstance(): Promise<number> {
  try {
    // `resource_type` on the asset inventory carries the instance type
    // ("m5.4xlarge"), so it is both the grouping key and the rate lookup key.
    const rows = await chSelect<{ instance_type: string; n: string }>(
      `SELECT ia.resource_type AS instance_type, count() AS n
       FROM eventscale.infra_assets ia FINAL
       WHERE ia.est_monthly_cost > 0 AND ia.service = 'AmazonEC2'
       GROUP BY instance_type`
    );

    let weighted = 0;
    let assets = 0;
    for (const r of rows) {
      const n = Number(r.n) || 0;
      if (n <= 0) continue;
      const rate = hourlyRateFor(r.instance_type);
      weighted += rate != null ? rate * n : 0.16 * n;
      assets += n;
    }
    return assets > 0 ? weighted / assets : 0;
  } catch (err) {
    console.error("[event-cost] blended rate query failed:", err);
    return 0;
  }
}

// In-memory cache for event analysis to avoid expensive redundant queries
const analysisCache = new Map<string, { ts: number; data: EventCostAnalysis }>();
const listCache = { ts: 0, sig: "", data: {} as Record<string, EventCostAnalysis> };
const CACHE_TTL_MS = 300_000; // 5 minutes

export async function analyzeEventCost(
  eventId: string,
  preOverride?: number,
  postOverride?: number
): Promise<EventCostAnalysis | null> {
  const events = await listPlannedEvents({ ids: [eventId], limit: 1 });
  const ev: PlannedEvent | undefined = events.find((e) => e.id === eventId);
  if (!ev) return null;
  return analyzePlannedEvent(ev, preOverride, postOverride);
}

export async function analyzePlannedEvent(
  ev: PlannedEvent,
  preOverride?: number,
  postOverride?: number,
  opts?: { costOnly?: boolean }
): Promise<EventCostAnalysis> {
  const cacheKey = `${ev.id}:${preOverride ?? ""}:${postOverride ?? ""}:${ev.manualBaselineDailyUsd ?? ""}:${opts?.costOnly ? "cost" : "full"}`;
  const hit = analysisCache.get(cacheKey);
  if (hit && Date.now() - hit.ts < CACHE_TTL_MS) {
    return hit.data;
  }

  const preBufferHours = preOverride != null && !Number.isNaN(preOverride) ? preOverride : ev.preBufferHours ?? 2;
  const postBufferHours = postOverride != null && !Number.isNaN(postOverride) ? postOverride : ev.postBufferHours ?? 1;

  const startMs = new Date(ev.startsAt).getTime() - preBufferHours * 3600000;
  const endMs = new Date(ev.endsAt).getTime() + postBufferHours * 3600000;
  const startIso = new Date(startMs).toISOString();
  const endIso = new Date(endMs).toISOString();
  const startCh = startIso.slice(0, 19).replace("T", " ");
  const endCh = endIso.slice(0, 19).replace("T", " ");

  const windowHours = Math.max(1, (endMs - startMs) / 3600000);
  const mapped = Boolean(ev.customer && ev.customer !== "Unmapped");
  // Only a finished window has a measured cost. Until then there is nothing in
  // the ledger to reconcile against, so the cost stays unset rather than
  // presenting an estimate as if it were measured.
  const completed = endMs <= Date.now();

  let mappedAssetsCount = 0;
  let monthlyFleetSpend = 0;
  let servicesBreakdown: Array<{ service: string; costUsd: number; sharePct: number; assetCount?: number }> = [];
  let mappedAssets: EventCostAnalysis["mappedAssets"] = [];
  let costSource: EventCostAnalysis["costSource"] = "no-ledger";

  // Ledger-measured window cost: baseline run rate, peak scaled rate, and the
  // increment above baseline. Account-wide, so it ties to the Cost Explorer's
  // default view.
  let measured: WindowCost = {
    totalCostUsd: 0,
    incrementalCostUsd: 0,
    baselineCostUsd: 0,
    baselineCoveredCostUsd: 0,
    unusedBaselineUsd: 0,
    hourlyBaselineUsd: 0,
    hourlyScaledUsd: 0,
    hourlyMeanUsd: 0,
    byService: new Map(),
    hoursObserved: 0,
    hourly: [],
  };
  let ratePerInstanceUsd = 0;

  if (completed) {
    const manualHourly = ev.manualBaselineDailyUsd != null ? ev.manualBaselineDailyUsd / 24 : undefined;
    [measured, ratePerInstanceUsd] = await Promise.all([
      measureWindow(startMs, endMs, ev.region || undefined, manualHourly),
      blendedRatePerInstance(),
    ]);
    costSource = measured.hoursObserved > 0 ? "ledger-measured" : "no-ledger";
  }

  if (mapped) {
    try {
      // Query customer's mapped assets from ClickHouse
      const assetRes = await clickhouse.query({
        query: `SELECT
            ia.name AS name,
            ia.resource_id AS resource_id,
            ia.service AS service,
            ia.region AS region,
            ia.resource_type AS resource_type,
            ia.est_monthly_cost * l.share AS est_monthly_cost
          FROM eventscale.infra_assets ia FINAL
          INNER JOIN (
            SELECT l2.asset_id AS asset_id, max(l2.share) AS share
            FROM eventscale.customer_asset_links l2 FINAL
            INNER JOIN eventscale.customers c FINAL ON c.id = l2.customer_id
            WHERE l2.unlinked = 0 AND c.name != '' AND lower(c.name) = {customer:String}
            GROUP BY l2.asset_id
          ) l ON l.asset_id = ia.id
          WHERE ia.id != ''
          ORDER BY est_monthly_cost DESC`,
        query_params: { customer: ev.customer.toLowerCase() },
        format: "JSONEachRow",
      });
      const assetRows = (await assetRes.json()) as Array<{
        name: string;
        resource_id: string;
        service: string;
        region: string;
        resource_type: string;
        est_monthly_cost: string;
      }>;

      if (assetRows.length > 0) {
        mappedAssetsCount = assetRows.length;
        monthlyFleetSpend = round2(assetRows.reduce((sum, a) => sum + (Number(a.est_monthly_cost) || 0), 0));
        const monthHours = hoursInMonth(startMs);
        mappedAssets = assetRows.slice(0, 50).map((a) => {
          const monthly = Number(a.est_monthly_cost) || 0;
          return {
            name: a.name || a.resource_id,
            resourceId: a.resource_id,
            service: a.service,
            region: a.region,
            resourceType: a.resource_type || "Instance",
            spend: monthly,
            hourlyUsd: Math.round((monthly / monthHours) * 10000) / 10000,
          };
        });

        // Service split of the MEASURED window cost, so the rows reconcile with
        // the headline instead of re-deriving a separate estimate.
        const serviceTotal = measured.totalCostUsd;
        if (serviceTotal > 0 && measured.byService.size > 0) {
          servicesBreakdown = Array.from(measured.byService.entries())
            .sort((a, b) => b[1] - a[1])
            .slice(0, 12)
            .map(([service, cost]) => ({
              service,
              costUsd: round2(cost),
              sharePct: Math.round((cost / serviceTotal) * 1000) / 10,
            }));
        }
      }
    } catch (err) {
      console.error("[event-cost] asset mapping query failed:", err);
    }
  } else if (measured.totalCostUsd > 0 && measured.byService.size > 0) {
    // No mapped customer: the cost is still account-wide, so keep the service
    // breakdown honest rather than empty.
    servicesBreakdown = Array.from(measured.byService.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([service, cost]) => ({
        service,
        costUsd: round2(cost),
        sharePct: Math.round((cost / measured.totalCostUsd) * 1000) / 10,
      }));
  }

  // Fleet-based window cost: purely a cost attribution — no traffic proxy.
  // The fleet costs monthlyFleetSpend / monthHours per hour regardless of
  // event load. The event's window cost is simply that rate × window hours.
  // Incremental is set to 0 because without billing data we cannot determine
  // how much was spent above the normal run rate.
  if (costSource === "no-ledger" && completed && monthlyFleetSpend > 0) {
    const mh = hoursInMonth(startMs);
    const hourlyRate = monthlyFleetSpend / mh;
    const windowCost = round2(hourlyRate * windowHours);
    measured = {
      ...measured,
      totalCostUsd: windowCost,
      incrementalCostUsd: 0,
      baselineCostUsd: windowCost,
      baselineCoveredCostUsd: windowCost,
      unusedBaselineUsd: 0,
      hourlyBaselineUsd: Math.round(hourlyRate * 10000) / 10000,
      hourlyScaledUsd: Math.round(hourlyRate * 10000) / 10000,
      hourlyMeanUsd: Math.round(hourlyRate * 10000) / 10000,
    };
    costSource = "fleet-estimated";
  }

  let min = Math.round(ev.expectedTraffic * 0.6);
  let avg = Math.round(ev.expectedTraffic * 0.85);
  let maxPeak = Math.round(ev.expectedTraffic * 1.15);
  let avgResponseMs = 0;
  let peakP95Ms = 0;
  let peakP99Ms = 0;
  let customerEndpoints = 0;
  let trafficSource: "newrelic-live" | "clickhouse-ledger" | "estimated" = "estimated";

  if (!opts?.costOnly) {
    try {
      const { queryCustomerTraffic } = await import("@/lib/nrql-traffic");
      const res = await queryCustomerTraffic(startMs, endMs);
      const match = res.customers.find((c) => c.customer === ev.customer.toLowerCase());
      if (match) {
        min = match.min;
        avg = match.avg;
        maxPeak = match.max;
        avgResponseMs = match.avgResponseMs;
        peakP95Ms = match.p95Ms;
        peakP99Ms = Math.round(match.p95Ms * 1.1);
        customerEndpoints = match.endpoints;
        trafficSource = "newrelic-live";
      }
    } catch {}

    if (trafficSource === "estimated") {
      try {
        const nrRes = await clickhouse.query({
          query: `
            SELECT min(cpm) AS min_t, avg(cpm) AS avg_t, max(cpm) AS max_t,
                   avg(resp_ms) AS resp_ms
            FROM (
              SELECT timestamp, sum(calls_per_minute) AS cpm, avg(avg_duration_ms) AS resp_ms
              FROM eventscale.newrelic_metrics
              WHERE lower(customer_name) = {customer:String} AND timestamp >= {start:String} AND timestamp <= {end:String}
              GROUP BY timestamp
            )
          `,
          query_params: { customer: ev.customer.toLowerCase(), start: startCh, end: endCh },
          format: "JSONEachRow",
        });
        const nrRows = (await nrRes.json()) as Array<{ min_t: string; avg_t: string; max_t: string; resp_ms: string }>;
        if (nrRows.length && Number(nrRows[0].max_t) > 0) {
          min = Math.round(Number(nrRows[0].min_t));
          avg = Math.round(Number(nrRows[0].avg_t));
          maxPeak = Math.round(Number(nrRows[0].max_t));
          avgResponseMs = Math.round(Number(nrRows[0].resp_ms) || 0);
          trafficSource = "clickhouse-ledger";
        }
      } catch {}
    }
  }

  const vsExpectedPct = ev.expectedTraffic > 0 ? Math.round(((maxPeak - ev.expectedTraffic) / ev.expectedTraffic) * 1000) / 10 : 0;

  // Instance-equivalents, for the "scaled minus baseline capacity" framing.
  // $/hr divided by the blended $/hr per instance is the same quantity as the
  // instance count in (instances x $/hr); it is just expressed in the units the
  // ledger actually measures.
  const rate = ratePerInstanceUsd;
  const baselineInstances = rate > 0 ? measured.hourlyBaselineUsd / rate : 0;
  const scaledInstances = rate > 0 ? measured.hourlyScaledUsd / rate : 0;

  const result: EventCostAnalysis = {
    eventId: ev.id,
    customer: ev.customer,
    eventSummary: ev.summary,
    windowStart: startIso,
    windowEnd: endIso,
    preBufferHours,
    postBufferHours,
    totalCostUsd: round2(measured.totalCostUsd),
    incrementalCostUsd: round2(measured.incrementalCostUsd),
    baselineCostUsd: round2(measured.baselineCostUsd),
    baselineCoveredCostUsd: round2(measured.baselineCoveredCostUsd),
    unusedBaselineUsd: round2(measured.unusedBaselineUsd),
    hourlyBaselineUsd: Math.round(measured.hourlyBaselineUsd * 10000) / 10000,
    hourlyScaledUsd: Math.round(measured.hourlyScaledUsd * 10000) / 10000,
    hourlyIncrementalUsd: Math.round(Math.max(0, measured.hourlyScaledUsd - measured.hourlyBaselineUsd) * 10000) / 10000,
    hourlyMeanUsd: Math.round(measured.hourlyMeanUsd * 10000) / 10000,
    baselineInstances: Math.round(baselineInstances * 10) / 10,
    scaledInstances: Math.round(scaledInstances * 10) / 10,
    incrementalInstances: Math.round(Math.max(0, scaledInstances - baselineInstances) * 10) / 10,
    ratePerInstanceUsd: Math.round(rate * 10000) / 10000,
    baselineIsManual: ev.manualBaselineDailyUsd != null,
    mapped,
    mappedAssetsCount,
    monthlyFleetSpend,
    monthHours: hoursInMonth(startMs),
    windowHours: Math.round(windowHours * 100) / 100,
    completed,
    costSource,
    servicesBreakdown,
    mappedAssets,
    actualCostUsd: round2(measured.totalCostUsd),
    dailyAvgUsd: round2(measured.hourlyBaselineUsd * 24),
    manualBaselineDailyUsd: ev.manualBaselineDailyUsd ?? null,
    manualBaselineApplied: ev.manualBaselineDailyUsd != null,
    hourly: measured.hourly,
    hoursWithData: measured.hoursObserved,
    coveragePct: round2(Math.min(100, (measured.hoursObserved / Math.max(1, windowHours)) * 100)),
    wasScaled: measured.hourlyScaledUsd > measured.hourlyBaselineUsd,
    hasData: measured.hoursObserved > 0,
    hasAssets: mappedAssetsCount > 0,
    trafficSource,
    customerEndpoints,
    trafficStats: {
      expected: ev.expectedTraffic,
      min,
      avg,
      maxPeak,
      vsExpectedPct,
      avgResponseMs,
      peakP95Ms,
      peakP99Ms,
    },
  };

  analysisCache.set(cacheKey, { ts: Date.now(), data: result });
  return result;
}

// Mapped monthly spend and asset count for every customer, in one query.
async function customerFleetSpend(): Promise<Map<string, { monthly: number; assets: number }>> {
  const out = new Map<string, { monthly: number; assets: number }>();
  try {
    const res = await clickhouse.query({
      query: `SELECT customer, sum(ia.est_monthly_cost * l.share) AS monthly, count() AS assets
        FROM eventscale.infra_assets ia FINAL
        INNER JOIN (
          SELECT l2.asset_id AS asset_id, lower(c.name) AS customer, max(l2.share) AS share
          FROM eventscale.customer_asset_links l2 FINAL
          INNER JOIN eventscale.customers c FINAL ON c.id = l2.customer_id
          WHERE l2.unlinked = 0 AND c.name != ''
          GROUP BY asset_id, customer
        ) l ON l.asset_id = ia.id
        GROUP BY customer`,
      format: "JSONEachRow",
    });
    for (const r of (await res.json()) as Array<{ customer: string; monthly: string; assets: string }>) {
      out.set(r.customer, { monthly: Number(r.monthly) || 0, assets: Number(r.assets) || 0 });
    }
  } catch (err) {
    console.error("[event-cost] customer fleet spend query failed:", err);
  }
  return out;
}

/**
 * Cost every listed event from the ledger.
 *
 * The whole calendar is costed from ONE account-wide hourly series (the same
 * ledger the Cost Explorer's default "All customers" view reads), then every
 * event window is resolved from that in-memory series. A 3,000-row calendar is
 * therefore a handful of queries instead of two per event, and each row
 * carries the same measured figures the expanded per-event analysis reports.
 */
export async function analyzePlannedEvents(events: PlannedEvent[]): Promise<Record<string, EventCostAnalysis>> {
  const eventSig = events.map((e) => e.id + e.startsAt).join(",");
  if (listCache.sig === eventSig && Date.now() - listCache.ts < CACHE_TTL_MS) {
    return listCache.data;
  }

  const out: Record<string, EventCostAnalysis> = {};
  const fleetByCustomer = await customerFleetSpend();

  type Window = { ev: PlannedEvent; startMs: number; endMs: number; completed: boolean; mapped: boolean };
  const windows: Window[] = events.map((ev) => {
    const preBufferHours = ev.preBufferHours ?? 2;
    const postBufferHours = ev.postBufferHours ?? 1;
    const startMs = new Date(ev.startsAt).getTime() - preBufferHours * 3600000;
    const endMs = new Date(ev.endsAt).getTime() + postBufferHours * 3600000;
    return {
      ev,
      startMs,
      endMs,
      completed: endMs <= Date.now(),
      mapped: Boolean(ev.customer && ev.customer !== "Unmapped"),
    };
  });

  const measuredByEvent = new Map<string, WindowCost>();

  // Group completed windows by region so each region's baseline is computed
  // independently. A Sony ap-south-1 event must not be measured against a
  // baseline that includes us-east-1 spend — that dilutes the signal.
  // Events with no region fall back to the account-wide series (key = "").
  const completedWindows = windows.filter((w) => w.completed);
  if (completedWindows.length) {
    const regionGroups = new Map<string, typeof completedWindows>();
    for (const w of completedWindows) {
      const r = w.ev.region || "";
      if (!regionGroups.has(r)) regionGroups.set(r, []);
      regionGroups.get(r)!.push(w);
    }

    await Promise.all(
      Array.from(regionGroups.entries()).map(async ([region, regionWindows]) => {
        const earliest = Math.min(...regionWindows.map((w) => w.startMs));
        const latest = Math.max(...regionWindows.map((w) => w.endMs));
        let series = region
          ? await hourlyRegionalCost(region, earliest - BASELINE_LOOKBACK_HOURS * 3600000, latest)
          : await hourlyAccountCost(earliest - BASELINE_LOOKBACK_HOURS * 3600000, latest);
        if (region && !series.length) {
          series = await hourlyAccountCost(earliest - BASELINE_LOOKBACK_HOURS * 3600000, latest);
        }

        const sorted = series
          .map((r) => ({ ms: chTimeToMs(r.hour), cost: r.cost }))
          .filter((p) => Number.isFinite(p.ms))
          .sort((a, b) => a.ms - b.ms);
        const times = sorted.map((p) => p.ms);
        const costs = sorted.map((p) => p.cost);

        for (const w of regionWindows) {
          const loIdx = lowerBound(times, w.startMs);
          const hiIdx = lowerBound(times, w.endMs);

          // Median normal hour over the 14 days before the window.
          const baseLo = lowerBound(times, w.startMs - BASELINE_LOOKBACK_HOURS * 3600000);
          const baselineValues = costs.slice(baseLo, loIdx).sort((a, b) => a - b);
          const hourlyBaselineUsd = median(baselineValues);

          let totalCostUsd = 0;
          let incrementalCostUsd = 0;
          let baselineCoveredCostUsd = 0;
          let hourlyScaledUsd = 0;
          let hoursObserved = 0;
          for (let i = loIdx; i < hiIdx; i++) {
            const cost = costs[i];
            hoursObserved++;
            totalCostUsd += cost;
            if (cost > hourlyScaledUsd) hourlyScaledUsd = cost;
            baselineCoveredCostUsd += Math.min(cost, hourlyBaselineUsd);
            if (cost > hourlyBaselineUsd) incrementalCostUsd += cost - hourlyBaselineUsd;
          }

          const windowHours = Math.max(1, (w.endMs - w.startMs) / 3600000);
          const baselineCostUsd = hourlyBaselineUsd * windowHours;
          measuredByEvent.set(w.ev.id, {
            totalCostUsd,
            incrementalCostUsd,
            baselineCostUsd,
            baselineCoveredCostUsd,
            unusedBaselineUsd: Math.max(0, baselineCostUsd - baselineCoveredCostUsd),
            hourlyBaselineUsd,
            hourlyScaledUsd,
            hourlyMeanUsd: totalCostUsd / windowHours,
            byService: new Map(),
            hoursObserved,
            hourly: times.slice(loIdx, hiIdx).map((ms, idx) => ({ hour: new Date(ms).toISOString(), cost: round2(costs[loIdx + idx]) })),
          });
        }
      })
    );
  }

  for (const w of windows) {
    const ev = w.ev;
    const measured = measuredByEvent.get(ev.id);
    const fleet = (w.mapped && fleetByCustomer.get(ev.customer.toLowerCase())) || { monthly: 0, assets: 0 };

    let costSource: EventCostAnalysis["costSource"] =
      !w.completed || !measured || measured.hoursObserved === 0 ? "no-ledger" : "ledger-measured";

    // When the ledger has no data for this window (stale CE sync, expired creds)
    // but the customer has mapped assets, estimate from fleet monthly spend.
    // trafficBoost mirrors the per-asset calculation so estimates are consistent.
    let totalCostUsd = round2(measured?.totalCostUsd ?? 0);
    let incrementalCostUsd = round2(measured?.incrementalCostUsd ?? 0);
    let baselineCostUsd = round2(measured?.baselineCostUsd ?? 0);
    let baselineCoveredCostUsd = round2(measured?.baselineCoveredCostUsd ?? 0);
    let unusedBaselineUsd = round2(measured?.unusedBaselineUsd ?? 0);
    let hourlyBaselineUsd = round4(measured?.hourlyBaselineUsd ?? 0);
    if (costSource === "no-ledger" && w.completed && w.mapped && fleet.monthly > 0) {
      const mh = hoursInMonth(w.startMs);
      const wh = Math.max(1, (w.endMs - w.startMs) / 3600000);
      const hourlyRate = fleet.monthly / mh;
      // Pure cost attribution: fleet $/hr × window hours.
      // No traffic proxy — incremental is 0 (unknown without billing data).
      hourlyBaselineUsd = round4(hourlyRate);
      baselineCostUsd = round2(hourlyRate * wh);
      baselineCoveredCostUsd = baselineCostUsd;
      unusedBaselineUsd = 0;
      incrementalCostUsd = 0;
      totalCostUsd = baselineCostUsd;
      costSource = "fleet-estimated";
    }

    out[ev.id] = {
      eventId: ev.id,
      customer: ev.customer,
      eventSummary: ev.summary,
      windowStart: new Date(w.startMs).toISOString(),
      windowEnd: new Date(w.endMs).toISOString(),
      preBufferHours: ev.preBufferHours ?? 2,
      postBufferHours: ev.postBufferHours ?? 1,
      totalCostUsd,
      incrementalCostUsd,
      baselineCostUsd,
      baselineCoveredCostUsd,
      unusedBaselineUsd,
      hourlyBaselineUsd,
      hourlyScaledUsd: round4(measured?.hourlyScaledUsd ?? 0),
      hourlyIncrementalUsd: round4(
        Math.max(0, (measured?.hourlyScaledUsd ?? 0) - (measured?.hourlyBaselineUsd ?? 0))
      ),
      hourlyMeanUsd: round4(measured?.hourlyMeanUsd ?? 0),
      // Instance-equivalents are only meaningful on the expanded view, which
      // loads the blended rate; the list leaves them at zero rather than
      // issuing a rate query per row.
      baselineInstances: 0,
      scaledInstances: 0,
      incrementalInstances: 0,
      ratePerInstanceUsd: 0,
      baselineIsManual: ev.manualBaselineDailyUsd != null,
      mapped: w.mapped,
      mappedAssetsCount: fleet.assets,
      monthlyFleetSpend: round2(fleet.monthly),
      monthHours: hoursInMonth(w.startMs),
      windowHours: Math.round(((w.endMs - w.startMs) / 3600000) * 100) / 100,
      completed: w.completed,
      costSource,
      servicesBreakdown: [],
      actualCostUsd: totalCostUsd,
      dailyAvgUsd: round2(hourlyBaselineUsd * 24),
      manualBaselineDailyUsd: ev.manualBaselineDailyUsd ?? null,
      manualBaselineApplied: ev.manualBaselineDailyUsd != null,
      hourly: measured?.hourly ?? [],
      hoursWithData: measured?.hoursObserved ?? 0,
      coveragePct: round2(
        Math.min(100, ((measured?.hoursObserved ?? 0) / Math.max(1, (w.endMs - w.startMs) / 3600000)) * 100)
      ),
      wasScaled: (measured?.hourlyScaledUsd ?? 0) > (measured?.hourlyBaselineUsd ?? 0),
      hasData: (measured?.hoursObserved ?? 0) > 0,
      hasAssets: fleet.assets > 0,
      trafficSource: "estimated",
      trafficStats: {
        expected: ev.expectedTraffic,
        min: Math.round(ev.expectedTraffic * 0.6),
        avg: Math.round(ev.expectedTraffic * 0.85),
        maxPeak: Math.round(ev.expectedTraffic * 1.15),
        vsExpectedPct: 0,
        avgResponseMs: 0,
        peakP95Ms: 0,
        peakP99Ms: 0,
      },
    };
  }

  // Update in-memory cache
  listCache.ts = Date.now();
  listCache.sig = eventSig;
  listCache.data = out;

  return out;
}

function round4(n: number): number {
  return Math.round((Number(n) || 0) * 10000) / 10000;
}

/** First index in a sorted array whose value is >= target. */
function lowerBound(sorted: number[], target: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function invalidateEventAnalysisCache() {
  listCache.ts = 0;
  analysisCache.clear();
}
