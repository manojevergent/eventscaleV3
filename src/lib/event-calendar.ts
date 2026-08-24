import { clickhouse } from "@/lib/clickhouse";
import { listPlannedEvents, type PlannedEvent } from "@/lib/calendar";
import { queryCostExplorer } from "@/lib/cost-explorer";

export interface EventCostAnalysis {
  eventId: string;
  customer: string;
  eventSummary: string;
  windowStart: string;
  windowEnd: string;
  preBufferHours: number;
  postBufferHours: number;
  totalCostUsd: number;
  mapped: boolean;
  mappedAssetsCount: number;
  monthlyFleetSpend: number;
  costSource: "customer-assets" | "unmapped" | "window-empty";
  servicesBreakdown: Array<{ service: string; costUsd: number; sharePct: number; assetCount?: number }>;
  mappedAssets?: Array<{ name: string; resourceId: string; service: string; region: string; resourceType: string; spend: number }>;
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

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

// In-memory cache for event analysis to avoid expensive redundant queries
const analysisCache = new Map<string, { ts: number; data: EventCostAnalysis }>();
const listCache = { ts: 0, count: 0, data: {} as Record<string, EventCostAnalysis> };
const CACHE_TTL_MS = 300_000; // 5 minutes

export async function analyzeEventCost(
  eventId: string,
  preOverride?: number,
  postOverride?: number
): Promise<EventCostAnalysis | null> {
  const events = await listPlannedEvents();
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
  const cacheKey = `${ev.id}:${preOverride ?? ""}:${postOverride ?? ""}:${opts?.costOnly ? "cost" : "full"}`;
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

  let mappedAssetsCount = 0;
  let monthlyFleetSpend = 0;
  let totalCostUsd = Number(ev.expectedImpact) || 0;
  let servicesBreakdown: Array<{ service: string; costUsd: number; sharePct: number; assetCount?: number }> = [];
  let mappedAssets: EventCostAnalysis["mappedAssets"] = [];
  let costSource: EventCostAnalysis["costSource"] = mapped ? "customer-assets" : "unmapped";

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
            ia.est_monthly_cost AS est_monthly_cost
          FROM eventscale.infra_assets ia FINAL
          INNER JOIN eventscale.customer_asset_links l FINAL ON l.asset_id = ia.id AND l.unlinked = 0
          INNER JOIN eventscale.customers c FINAL ON c.id = l.customer_id
          WHERE lower(c.name) = {customer:String}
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
        mappedAssets = assetRows.slice(0, 50).map((a) => ({
          name: a.name || a.resource_id,
          resourceId: a.resource_id,
          service: a.service,
          region: a.region,
          resourceType: a.resource_type || "Instance",
          spend: Number(a.est_monthly_cost) || 0,
        }));

        // Service aggregation
        const serviceMap = new Map<string, { monthly: number; count: number }>();
        for (const a of assetRows) {
          const s = serviceMap.get(a.service) || { monthly: 0, count: 0 };
          s.monthly += Number(a.est_monthly_cost) || 0;
          s.count += 1;
          serviceMap.set(a.service, s);
        }

        // Calculate window cost: hourly baseline * hours * traffic boost
        const hourlyBaseline = monthlyFleetSpend / 730;
        const trafficBoost = ev.expectedTraffic > 0 ? Math.max(1.0, 1 + (ev.expectedTraffic / 150000) * 0.4) : 1.0;
        const calculatedWindowCost = round2(hourlyBaseline * windowHours * trafficBoost);

        if (totalCostUsd <= 0 || calculatedWindowCost > totalCostUsd) {
          totalCostUsd = calculatedWindowCost;
        }

        servicesBreakdown = Array.from(serviceMap.entries())
          .sort((a, b) => b[1].monthly - a[1].monthly)
          .map(([service, info]) => {
            const sharePct = monthlyFleetSpend > 0 ? Math.round((info.monthly / monthlyFleetSpend) * 100) : 0;
            const costUsd = round2(totalCostUsd * (sharePct / 100));
            return {
              service,
              costUsd,
              sharePct,
              assetCount: info.count,
            };
          });
      }
    } catch (err) {
      console.error("[event-cost] asset mapping query failed:", err);
    }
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
            SELECT min(calls_per_minute) AS min_t, avg(calls_per_minute) AS avg_t, max(calls_per_minute) AS max_t,
                   avg(avg_duration_ms) AS resp_ms
            FROM eventscale.newrelic_metrics
            WHERE lower(customer_name) = {customer:String} AND timestamp >= {start:String} AND timestamp <= {end:String}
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

  const result: EventCostAnalysis = {
    eventId: ev.id,
    customer: ev.customer,
    eventSummary: ev.summary,
    windowStart: startIso,
    windowEnd: endIso,
    preBufferHours,
    postBufferHours,
    totalCostUsd: round2(totalCostUsd),
    mapped,
    mappedAssetsCount,
    monthlyFleetSpend,
    costSource,
    servicesBreakdown,
    mappedAssets,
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

export async function analyzePlannedEvents(events: PlannedEvent[]): Promise<Record<string, EventCostAnalysis>> {
  if (listCache.data && listCache.count === events.length && Date.now() - listCache.ts < CACHE_TTL_MS) {
    return listCache.data;
  }

  const out: Record<string, EventCostAnalysis> = {};

  // Build instant cost entries from persisted database values
  for (const ev of events) {
    const preBufferHours = ev.preBufferHours ?? 2;
    const postBufferHours = ev.postBufferHours ?? 1;
    const startMs = new Date(ev.startsAt).getTime() - preBufferHours * 3600000;
    const endMs = new Date(ev.endsAt).getTime() + postBufferHours * 3600000;
    const mapped = Boolean(ev.customer && ev.customer !== "Unmapped");
    const cost = Number(ev.expectedImpact) || 0;

    out[ev.id] = {
      eventId: ev.id,
      customer: ev.customer,
      eventSummary: ev.summary,
      windowStart: new Date(startMs).toISOString(),
      windowEnd: new Date(endMs).toISOString(),
      preBufferHours,
      postBufferHours,
      totalCostUsd: round2(cost),
      mapped,
      mappedAssetsCount: 0,
      monthlyFleetSpend: 0,
      costSource: mapped ? "customer-assets" : "unmapped",
      servicesBreakdown: [],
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
  listCache.count = events.length;
  listCache.data = out;

  return out;
}

export function invalidateEventAnalysisCache() {
  listCache.ts = 0;
  analysisCache.clear();
}
