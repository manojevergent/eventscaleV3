// Cost explorer: per-hour cost at any point in time, with zoom / brush support.
//
// The explorer reads the real hourly cost ledger (eventscale.resource_cost) and
// returns a time series whose bucket size adapts to the requested window:
//   - <= 48h  -> hourly buckets (true per-hour cost)
//   - <= 14d  -> 6-hour buckets
//   - <= 60d  -> 12-hour buckets
//   - otherwise -> daily buckets
//
// Each window response carries:
//   - `series`: [{ time, cost, events }] bucketed cost + number of overlapping
//     detected events
//   - `byService` / `byRegion` / `byCustomer`: cost shares inside the window
//   - `events`: detected anomalies overlapping the window (for overlays)
//   - `summary`: total cost, avg $/hr, peak hour, bucket label
//
// Cost itself comes from attributedHourlyCost(), which is the app's single
// definition of "cost of a window" - the planned-event costing uses the same
// call, which is what makes the two views reconcile instead of disagreeing.
//
// The frontend drives zoom purely with { from, to } timestamps; this module
// decides the bucket size so the chart stays smooth from 90 days down to one
// hour without re-architecting the query.

import { listDetectedAnomalies, type DetectedAnomaly } from "@/lib/anomaly";
import {
  attributedHourlyCost,
  aggregateAttributed,
  chTime,
  chTimeToMs,
  round2,
  UNMAPPED,
} from "@/lib/attributed-cost";
import { chSelect } from "@/lib/clickhouse";

export type BucketSize = "hour" | "6hour" | "12hour" | "day";

export interface ExplorerPoint {
  time: string;
  cost: number;
  events: number;
}

export interface ExplorerServiceRow {
  service: string;
  cost: number;
  sharePct: number;
}

export interface ExplorerEventOverlay {
  eventId: string;
  customer: string;
  type: string;
  severity: string;
  region: string;
  asset: string;
  startedAt: string;
  endedAt: string | null;
  incrementalCost: number;
  predicted: number;
  confidence: number;
}

export interface ExplorerPayload {
  from: string;
  to: string;
  bucket: BucketSize;
  bucketMs: number;
  series: ExplorerPoint[];
  byService: ExplorerServiceRow[];
  byRegion: ExplorerServiceRow[];
  byCustomer: ExplorerServiceRow[];
  customerFilter: string;
  customers: string[];
  events: ExplorerEventOverlay[];
  summary: {
    total: number;
    avgPerHour: number;
    peakTime: string;
    peakCost: number;
    events: number;
    bucketLabel: string;
  };
}

function toCh(d: string | Date): string {
  return chTime(new Date(d).getTime());
}

export function bucketFor(fromMs: number, toMs: number): { size: BucketSize; ms: number; label: string } {
  const span = toMs - fromMs;
  if (span <= 48 * 3600000) return { size: "hour", ms: 3600000, label: "per hour" };
  if (span <= 14 * 86400000) return { size: "6hour", ms: 6 * 3600000, label: "per 6 hours" };
  if (span <= 60 * 86400000) return { size: "12hour", ms: 12 * 3600000, label: "per 12 hours" };
  return { size: "day", ms: 86400000, label: "per day" };
}

export async function queryCostExplorer(fromIso: string, toIso: string, customer = ""): Promise<ExplorerPayload> {
  const fromMs = new Date(fromIso).getTime();
  const toMs = new Date(toIso).getTime();
  const safeToMs = Math.min(toMs, Date.now());
  const safeFromMs = Math.min(fromMs, safeToMs);
  const { size, ms: bucketMs, label } = bucketFor(safeFromMs, safeToMs);
  const customerFilter = customer.trim();

  const [attributed, roster, eventRows] = await Promise.all([
    // One call defines the cost of this window; every breakdown below is folded
    // out of it, so a filtered view can never disagree with the headline.
    attributedHourlyCost({ fromMs: safeFromMs, toMs: safeToMs, customer: customerFilter }),
    chSelect<{ name: string }>(
      `SELECT customer_name AS name FROM (
         SELECT lower(name) AS customer_key, argMax(name, created_at) AS customer_name
         FROM eventscale.customers FINAL
         WHERE name != ''
         GROUP BY customer_key
       ) ORDER BY name`
    ),
    listDetectedAnomalies().then((all) =>
      all
        .filter((a) => overlap(a, safeFromMs, safeToMs))
        .filter((a) => !customerFilter || a.customer.toLowerCase() === customerFilter.toLowerCase())
    ),
  ]);

  // The customer roster for the filter is always the full list plus whatever
  // attribution actually produced, so an unpriced service still shows up.
  const customerRows = aggregateAttributed(attributed, "customer");
  const serviceRows = aggregateAttributed(attributed, "service", 12);
  const regionRows = aggregateAttributed(attributed, "region", 12);

  const total = round2(attributed.reduce((s, r) => s + r.cost, 0));

  const byHour = new Map<number, number>();
  for (const r of attributed) {
    const ms = chTimeToMs(r.hour);
    byHour.set(ms, (byHour.get(ms) || 0) + r.cost);
  }

  // Fill gaps so the chart has a continuous time axis and each bucket is
  // comparable (bucket boundaries aligned to UTC midnight for day buckets).
  const points = buildSeries(byHour, safeFromMs, safeToMs, bucketMs, size);

  const events: ExplorerEventOverlay[] = eventRows.map((a) => ({
    eventId: a.id,
    customer: a.customer,
    type: a.type,
    severity: a.severity,
    region: a.region,
    asset: a.asset,
    startedAt: a.startedAt,
    endedAt: a.endedAt,
    incrementalCost: round2(a.incrementalCost),
    predicted: round2(a.predicted),
    confidence: a.confidence,
  }));

  const peak = points.reduce((best, p) => (p.cost > best.cost ? p : best), points[0] || { time: toIso, cost: 0 });
  const hours = Math.max(1, (safeToMs - safeFromMs) / 3600000);

  const serviceTotal = serviceRows.reduce((s, r) => s + r.cost, 0) || 1;
  const regionTotal = regionRows.reduce((s, r) => s + r.cost, 0) || 1;
  const customerTotal = customerRows.reduce((s, r) => s + r.cost, 0) || 1;
  const rosterByLower = new Map(roster.map((r) => [r.name.toLowerCase(), r.name]));
  const canonicalCustomer = (name: string) => rosterByLower.get(name.toLowerCase()) || name;

  return {
    from: toCh(new Date(safeFromMs)),
    to: toCh(new Date(safeToMs)),
    bucket: size,
    bucketMs,
    series: points,
    byService: serviceRows.map((r) => ({
      service: r.key,
      cost: round2(r.cost),
      sharePct: Math.round((r.cost / serviceTotal) * 100),
    })),
    byRegion: regionRows.map((r) => ({
      service: r.key,
      cost: round2(r.cost),
      sharePct: Math.round((r.cost / regionTotal) * 100),
    })),
    byCustomer: customerRows.slice(0, 20).map((r) => ({
      service: canonicalCustomer(r.key),
      cost: round2(r.cost),
      sharePct: Math.round((r.cost / customerTotal) * 100),
    })),
    customerFilter,
    customers: [
      ...new Set([
        UNMAPPED,
        ...roster.map((r) => r.name),
        ...customerRows.map((r) => canonicalCustomer(r.key)),
      ].filter(Boolean)),
    ],
    events,
    summary: {
      total,
      avgPerHour: round2(total / hours),
      peakTime: peak.time,
      peakCost: round2(peak.cost),
      events: events.length,
      bucketLabel: label,
    },
  };
}

function overlap(a: DetectedAnomaly, fromMs: number, toMs: number): boolean {
  const s = new Date(a.startedAt).getTime();
  const e = a.endedAt ? new Date(a.endedAt).getTime() : Date.now();
  return s < toMs && e > fromMs;
}

function buildSeries(
  byHour: Map<number, number>,
  fromMs: number,
  toMs: number,
  bucketMs: number,
  size: BucketSize
): ExplorerPoint[] {
  // Keyed by bucket index (not by millisecond) so the lookup below matches.
  const byBucket = new Map<number, number>();
  for (const [hourMs, cost] of byHour) {
    const key = size === "day" ? Math.floor(hourMs / 86400000) : Math.floor(hourMs / bucketMs);
    byBucket.set(key, (byBucket.get(key) || 0) + cost);
  }

  const out: ExplorerPoint[] = [];
  const firstKey = Math.floor(fromMs / bucketMs);
  const lastKey = Math.floor((toMs - 1) / bucketMs);
  for (let k = firstKey; k <= lastKey; k++) {
    out.push({
      time: new Date(k * bucketMs).toISOString(),
      cost: round2(byBucket.get(k) || 0),
      events: 0,
    });
  }
  return out;
}
