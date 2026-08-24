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
//   - `byService` / `byRegion`: cost shares inside the window
//   - `events`: detected anomalies overlapping the window (for overlays)
//   - `summary`: total cost, avg $/hr, peak hour, bucket label
//
// The frontend drives zoom purely with { from, to } timestamps; this module
// decides the bucket size so the chart stays smooth from 90 days down to one
// hour without re-architecting the query.

import { listDetectedAnomalies, type DetectedAnomaly } from "@/lib/anomaly";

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
  return new Date(d).toISOString().slice(0, 19).replace("T", " ");
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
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

  const startCh = toCh(new Date(safeFromMs));
  const endCh = toCh(new Date(safeToMs));
  const customerFilter = customer.trim();

  const mapJoin = `
    LEFT JOIN (
      SELECT resource_id, any(customer_name) AS customer_name
      FROM (
        SELECT ia.resource_id AS resource_id, c.name AS customer_name
        FROM eventscale.infra_assets AS ia FINAL
        INNER JOIN eventscale.customer_asset_links AS l FINAL
          ON l.asset_id = ia.id AND l.unlinked = 0 AND l.customer_id != ''
        INNER JOIN eventscale.customers AS c FINAL
          ON c.id = l.customer_id AND c.name != ''
      )
      GROUP BY resource_id
    ) AS m ON m.resource_id = rc.resource_id
  `;
  const customerExpr = `ifNull(nullIf(m.customer_name, ''), 'Unmapped')`;
  const customerWhere = customerFilter
    ? ` AND ${customerExpr} = {customer:String}`
    : "";

  const bucketExpr =
    size === "hour"
      ? "toStartOfHour(rc.timestamp)"
      : size === "6hour"
        ? "toStartOfInterval(rc.timestamp, INTERVAL 6 HOUR)"
        : size === "12hour"
          ? "toStartOfInterval(rc.timestamp, INTERVAL 12 HOUR)"
          : "toDate(rc.timestamp)";

  const params = { start: startCh, end: endCh, customer: customerFilter };

  const [seriesRows, serviceRows, regionRows, customerRows, roster, eventRows] = await Promise.all([
    queryAll<{ time: string; cost: string }>(
      `SELECT ${bucketExpr} AS time, sum(rc.cost_usd) AS cost
       FROM eventscale.resource_cost AS rc
       ${mapJoin}
       WHERE rc.timestamp >= {start:String} AND rc.timestamp < {end:String}${customerWhere}
       GROUP BY time ORDER BY time`,
      params
    ),
    queryAll<{ service: string; cost: string }>(
      `SELECT rc.service AS service, sum(rc.cost_usd) AS cost
       FROM eventscale.resource_cost AS rc
       ${mapJoin}
       WHERE rc.timestamp >= {start:String} AND rc.timestamp < {end:String}${customerWhere}
       GROUP BY service ORDER BY cost DESC LIMIT 12`,
      params
    ),
    queryAll<{ region: string; cost: string }>(
      `SELECT rc.region AS region, sum(rc.cost_usd) AS cost
       FROM eventscale.resource_cost AS rc
       ${mapJoin}
       WHERE rc.timestamp >= {start:String} AND rc.timestamp < {end:String}${customerWhere}
       GROUP BY region ORDER BY cost DESC LIMIT 12`,
      params
    ),
    queryAll<{ customer: string; cost: string }>(
      `SELECT ${customerExpr} AS customer, sum(rc.cost_usd) AS cost
       FROM eventscale.resource_cost AS rc
       ${mapJoin}
       WHERE rc.timestamp >= {start:String} AND rc.timestamp < {end:String}
       GROUP BY customer ORDER BY cost DESC LIMIT 20`,
      params
    ),
    queryAll<{ name: string }>(`SELECT name FROM eventscale.customers FINAL WHERE name != '' ORDER BY name`),
    listDetectedAnomalies().then((all) =>
      all.filter((a) => overlap(a, safeFromMs, safeToMs)).filter((a) => !customerFilter || a.customer === customerFilter)
    ),
  ]);

  // Fill gaps so the chart has a continuous time axis and each bucket is
  // comparable (bucket boundaries aligned to UTC midnight for day buckets).
  const points = buildSeries(seriesRows, safeFromMs, safeToMs, bucketMs, size);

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

  const total = round2(points.reduce((s, p) => s + p.cost, 0));
  const peak = points.reduce((best, p) => (p.cost > best.cost ? p : best), points[0] || { time: toIso, cost: 0 });
  const hours = Math.max(1, (safeToMs - safeFromMs) / 3600000);

  const serviceTotal = serviceRows.reduce((s, r) => s + (Number(r.cost) || 0), 0) || 1;
  const regionTotal = regionRows.reduce((s, r) => s + (Number(r.cost) || 0), 0) || 1;
  const customerTotal = customerRows.reduce((s, r) => s + (Number(r.cost) || 0), 0) || 1;

  return {
    from: toCh(new Date(safeFromMs)),
    to: toCh(new Date(safeToMs)),
    bucket: size,
    bucketMs,
    series: points,
    byService: serviceRows.map((r) => ({
      service: r.service,
      cost: round2(Number(r.cost) || 0),
      sharePct: Math.round(((Number(r.cost) || 0) / serviceTotal) * 100),
    })),
    byRegion: regionRows.map((r) => ({
      service: r.region,
      cost: round2(Number(r.cost) || 0),
      sharePct: Math.round(((Number(r.cost) || 0) / regionTotal) * 100),
    })),
    byCustomer: customerRows.map((r) => ({
      service: r.customer,
      cost: round2(Number(r.cost) || 0),
      sharePct: Math.round(((Number(r.cost) || 0) / customerTotal) * 100),
    })),
    customerFilter,
    customers: [...new Set(["Unmapped", ...roster.map((r) => r.name), ...customerRows.map((r) => r.customer)].filter(Boolean))],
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
  rows: Array<{ time: string; cost: string }>,
  fromMs: number,
  toMs: number,
  bucketMs: number,
  size: BucketSize
): ExplorerPoint[] {
  const byKey = new Map<string, number>();
  for (const r of rows) {
    // Normalise the returned bucket label back to a UTC ms boundary.
    const ts = size === "day" ? r.time + "T00:00:00Z" : r.time.replace(" ", "T") + "Z";
    const ms = new Date(ts).getTime();
    const key = Math.floor(ms / bucketMs);
    byKey.set(String(key), (byKey.get(String(key)) || 0) + (Number(r.cost) || 0));
  }

  const out: ExplorerPoint[] = [];
  const firstKey = Math.floor(fromMs / bucketMs);
  const lastKey = Math.floor((toMs - 1) / bucketMs);
  for (let k = firstKey; k <= lastKey; k++) {
    out.push({
      time: new Date(k * bucketMs).toISOString(),
      cost: round2(byKey.get(String(k)) || 0),
      events: 0,
    });
  }
  return out;
}

async function queryAll<T>(sql: string, params?: Record<string, unknown>): Promise<T[]> {
  try {
    const { chSelect } = await import("@/lib/clickhouse");
    return await chSelect<T>(sql, params);
  } catch (err) {
    console.error("[cost-explorer] query failed:", err);
    return [];
  }
}
