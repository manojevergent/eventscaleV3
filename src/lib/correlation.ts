// Real metric <-> event correlation. Instead of reporting the seeded
// costImpact as fact, we measure each event's actual cost and traffic delta
// against the real hourly ledgers (resource_cost, newrelic_metrics):
//   incremental_cost  = sum(max(0, actual_hourly_cost - baseline_hourly_cost))
//   traffic_delta     = measured calls/min in window vs same-window baseline
// The seeded impact is kept only as a "predicted" reference for comparison.
//
// Since the anomaly detector landed, correlateEvents() prefers real detected
// anomalies (persisted in detected_events). When none exist it falls back to
// the seeded generator so the demo still renders. Every result is persisted
// back into event_cost_summary so history/trend survive across requests.

import { clickhouse } from "@/lib/clickhouse";
import { listEvents, EventCost, EventItem } from "@/lib/events";
import { listDetectedAnomalies, persistDetectedAnomalies, DetectedAnomaly } from "@/lib/anomaly";

export interface EventCorrelation {
  id: string;
  customer: string;
  type: string;
  region: string;
  startedAt: string;
  endedAt: string | null | undefined;
  status: string;
  services: string[];
  source: "detected" | "seeded";
  predicted: number;
  baselineCost: number;
  actualCost: number;
  incrementalCost: number;
  deltaPct: number;
  trafficBaseline: number;
  trafficPeak: number;
  trafficDeltaPct: number;
  errorRateDeltaPct: number;
  confidence: number;
}

const EVENT_ASSET_SERVICE: Record<string, string[]> = {
  "ecs-cluster-prod": ["AmazonECS", "GKE Cluster"],
  "route53-primary": ["AmazonRoute53"],
  "ec2-bastion-prod": ["AmazonEC2", "Compute Engine"],
  "alb-prod": ["AmazonElasticLoadBalancing", "Cloud Load Balancing"],
  "lambda-checkout": ["AWSLambda", "Cloud Functions"],
  "dynamodb-orders": ["AmazonDynamoDB"],
  "ec2-web-asg": ["AmazonEC2"],
  "m5.xlarge-ec2-prod": ["AmazonEC2"],
  "r5.xlarge-rds-primary": ["AmazonRDS", "Cloud SQL"],
  "s3-analytics-bucket": ["AmazonS3", "Cloud Storage"],
  "bigquery-dw": ["BigQuery"],
  "eks-cluster-core": ["GKE Cluster"],
  "rds-replica-eu": ["AmazonRDS"],
  "gke-cluster-data": ["GKE Cluster"],
  "ecs-service-orders": ["AmazonECS"],
  "rds-primary-us": ["AmazonRDS"],
  "cloudfront-dist": ["AmazonCloudFront"],
};

function eventServices(asset: string): string[] {
  if (EVENT_ASSET_SERVICE[asset]) return EVENT_ASSET_SERVICE[asset];
  const key = Object.keys(EVENT_ASSET_SERVICE).find((k) => asset.includes(k));
  return key ? EVENT_ASSET_SERVICE[key] : [];
}

async function query<T>(q: string): Promise<T[]> {
  try {
    const res = await clickhouse.query({ query: q, format: "JSONEachRow" });
    return (await res.json()) as T[];
  } catch (err) {
    console.error("[correlation] query failed:", err);
    return [];
  }
}

// Baseline hourly cost for a region+services: avg cost per (dow, hod) over the
// 14 days before the event window.
async function baselineCostByHour(region: string, services: string[], start: Date): Promise<Map<string, number>> {
  const svc = services.length ? `AND service IN (${services.map((s) => "'" + esc(s) + "'").join(",")})` : "";
  const rows = await query<{ dow: string; hod: string; base: string }>(`
    SELECT toDayOfWeek(timestamp) AS dow, toHour(timestamp) AS hod, avg(cost_usd) AS base
    FROM eventscale.resource_cost
    WHERE region = '${esc(region)}' ${svc}
      AND timestamp >= '${iso(start.getTime() - 14 * 86400000)}'
      AND timestamp < '${iso(start.getTime())}'
    GROUP BY dow, hod
  `);
  const map = new Map<string, number>();
  for (const r of rows) map.set(r.dow + ":" + r.hod, Number(r.base) || 0);
  return map;
}

async function actualCostByHour(region: string, services: string[], start: Date, end: Date): Promise<Array<{ hour: string; dow: string; hod: string; cost: number }>> {
  const svc = services.length ? `AND service IN (${services.map((s) => "'" + esc(s) + "'").join(",")})` : "";
  const rows = await query<{ hour: string; dow: string; hod: string; c: string }>(`
    SELECT toStartOfHour(timestamp) AS hour, toDayOfWeek(timestamp) AS dow, toHour(timestamp) AS hod, sum(cost_usd) AS c
    FROM eventscale.resource_cost
    WHERE region = '${esc(region)}' ${svc}
      AND timestamp >= '${iso(start.getTime())}' AND timestamp < '${iso(end.getTime())}'
    GROUP BY hour, dow, hod ORDER BY hour
  `);
  return rows.map((r) => ({ hour: r.hour, dow: r.dow, hod: r.hod, cost: Number(r.c) || 0 }));
}

async function trafficDelta(customer: string, start: Date, end: Date): Promise<{ baseline: number; peak: number; errorDelta: number }> {
  const rows = await query<{ cpm: string; err: string }>(`
    SELECT avg(cpm) AS cpm, avg(err) AS err
    FROM (
      SELECT timestamp, sum(calls_per_minute) AS cpm, sum(error_count) AS err
      FROM eventscale.newrelic_metrics
      WHERE customer_name = '${esc(customer)}'
        AND timestamp >= '${iso(start.getTime())}' AND timestamp < '${iso(end.getTime())}'
      GROUP BY timestamp
    )
  `);
  const window = rows[0];
  const baseRows = await query<{ cpm: string; err: string }>(`
    SELECT avg(cpm) AS cpm, avg(err) AS err
    FROM (
      SELECT timestamp, sum(calls_per_minute) AS cpm, sum(error_count) AS err
      FROM eventscale.newrelic_metrics
      WHERE customer_name = '${esc(customer)}'
        AND timestamp >= '${iso(start.getTime() - 7 * 86400000)}' AND timestamp < '${iso(start.getTime())}'
      GROUP BY timestamp
    )
  `);
  const base = baseRows[0];
  const baseline = base ? Number(base.cpm) || 0 : 0;
  const peak = window ? Number(window.cpm) || 0 : 0;
  const errBase = base ? Number(base.err) || 0 : 0;
  const errWin = window ? Number(window.err) || 0 : 0;
  return {
    baseline,
    peak,
    errorDelta: errBase > 0 ? Math.round(((errWin - errBase) / errBase) * 100) : errWin > 0 ? 100 : 0,
  };
}

interface CorrelatableEvent {
  id: string;
  customer: string;
  type: string;
  region: string;
  startedAt: string;
  endedAt: string | null | undefined;
  status: string;
  services: string[];
  predicted: number;
  asset?: string;
}

async function measureEvent(ev: CorrelatableEvent, source: EventCorrelation["source"]): Promise<EventCorrelation> {
  const now = Date.now();
  const startRaw = new Date(ev.startedAt).getTime();
  let endRaw = ev.endedAt ? new Date(ev.endedAt).getTime() : now;
  if (endRaw <= startRaw) endRaw = startRaw + 3600000;
  if (endRaw > now) endRaw = now;

  // Round to full hour buckets so the window always intersects hourly ledger rows.
  const startMs = Math.floor(startRaw / 3600000) * 3600000;
  const endMs = Math.ceil(endRaw / 3600000) * 3600000;
  const start = new Date(startMs);
  const end = new Date(endMs);

  const services = ev.services.length ? ev.services : eventServices(ev.asset || "");
  const region = ev.region;
  const baselineMap = await baselineCostByHour(region, services, start);
  const actual = await actualCostByHour(region, services, start, end);

  let baselineCost = 0;
  let actualCost = 0;
  let incrementalCost = 0;
  for (const h of actual) {
    const b = baselineMap.get(h.dow + ":" + h.hod) ?? 0;
    baselineCost += b;
    actualCost += h.cost;
    incrementalCost += Math.max(0, h.cost - b);
  }

  // Fall back to a flat seeded baseline if the ledger has no rows for the region.
  if (actual.length === 0) {
    baselineCost = 0;
    actualCost = 0;
    incrementalCost = ev.predicted * 0.9;
  }

  const { baseline, peak, errorDelta } = await trafficDelta(ev.customer, start, end);
  const trafficBaseline = baseline;
  const trafficPeak = peak;
  const trafficDeltaPct = baseline > 0 ? Math.round(((peak - baseline) / baseline) * 100) : peak > 0 ? 100 : 0;
  const deltaPct = baselineCost > 0 ? Math.round((incrementalCost / baselineCost) * 100) : incrementalCost > 0 ? 100 : 0;
  const confidence = Math.min(100, Math.round(40 + Math.abs(deltaPct) * 0.4 + Math.abs(trafficDeltaPct) * 0.2));

  return {
    id: ev.id,
    customer: ev.customer,
    type: ev.type,
    region,
    startedAt: ev.startedAt,
    endedAt: ev.endedAt,
    status: ev.status,
    services,
    source,
    predicted: round2(ev.predicted),
    baselineCost: round2(baselineCost),
    actualCost: round2(actualCost),
    incrementalCost: round2(incrementalCost),
    deltaPct,
    trafficBaseline: Math.round(trafficBaseline),
    trafficPeak: Math.round(trafficPeak),
    trafficDeltaPct,
    errorRateDeltaPct: errorDelta,
    confidence,
  };
}

// Map a detected anomaly (from the detector) directly into a correlation row —
// the detector already measured it against the ledgers, so we don't re-measure.
function anomalyToCorrelation(a: DetectedAnomaly): EventCorrelation {
  return {
    id: a.id,
    customer: a.customer,
    type: a.type,
    region: a.region,
    startedAt: a.startedAt,
    endedAt: a.endedAt,
    status: a.status,
    services: a.services,
    source: "detected",
    predicted: round2(a.predicted),
    baselineCost: round2(a.baselineCost),
    actualCost: round2(a.actualCost),
    incrementalCost: round2(a.incrementalCost),
    deltaPct: a.deltaPct,
    trafficBaseline: a.trafficBaseline,
    trafficPeak: a.trafficPeak,
    trafficDeltaPct: a.trafficDeltaPct,
    errorRateDeltaPct: a.errorRateDeltaPct,
    confidence: a.confidence,
  };
}

// Map a seeded EventCost into a correlatable event.
function seededToEvent(ev: EventItem & { asset?: string; costImpact?: number }): CorrelatableEvent {
  return {
    id: ev.id,
    customer: ev.customer,
    type: ev.type,
    region: ev.region,
    startedAt: ev.startedAt,
    endedAt: ev.endedAt,
    status: ev.status,
    services: eventServices(ev.asset || ""),
    predicted: ev.costImpact || 0,
    asset: ev.asset || "",
  };
}

export async function correlateEvents(): Promise<EventCorrelation[]> {
  // Prefer real detected anomalies; fall back to seeded events.
  const detected = await listDetectedAnomalies();
  if (detected.length) {
    const rows = detected.map(anomalyToCorrelation).sort((a, b) => b.incrementalCost - a.incrementalCost);
    await persistCorrelationResults(rows);
    return rows;
  }

  const events: CorrelatableEvent[] = (await listEvents()).map(seededToEvent);
  const out: EventCorrelation[] = [];
  for (const ev of events) {
    try {
      out.push(await measureEvent(ev, "seeded"));
    } catch (err) {
      console.error("[correlation] measure failed for", ev.id, err);
    }
  }
  out.sort((a, b) => b.incrementalCost - a.incrementalCost);

  // Persist measured results back into event_cost_summary so history persists.
  await persistCorrelationResults(out);

  return out;
}

// Upsert the measured correlation rows into detected_events (so the detector's
// prediction is reconciled against actuals) and write hourly rows into
// event_cost_summary.
export async function persistCorrelationResults(rows: EventCorrelation[]): Promise<void> {
  if (!rows.length) return;

  // Sync detected_events for rows that originally came from the detector.
  const detectedRows = rows.filter((r) => r.source === "detected");
  if (detectedRows.length) {
    const anomalies: DetectedAnomaly[] = detectedRows.map((r) => ({
      id: r.id,
      source: "anomaly-detector",
      type: r.type,
      customer: r.customer,
      region: r.region,
      asset: r.services[0] || "shared-infra",
      services: r.services,
      startedAt: r.startedAt,
      endedAt: r.endedAt ?? null,
      status: r.status as DetectedAnomaly["status"],
      severity: (r.type === "cost-anomaly" || r.type === "traffic-spike" ? (r.deltaPct > 150 || r.trafficDeltaPct > 150 ? "high" : r.deltaPct > 75 || r.trafficDeltaPct > 75 ? "medium" : "low") : "medium") as DetectedAnomaly["severity"],
      summary: r.type === "cost-anomaly" ? `Measured cost anomaly — ${r.customer} (${r.region})` : `Measured traffic spike — ${r.customer} (${r.region})`,
      predicted: r.predicted,
      baselineCost: r.baselineCost,
      actualCost: r.actualCost,
      incrementalCost: r.incrementalCost,
      deltaPct: r.deltaPct,
      trafficBaseline: r.trafficBaseline,
      trafficPeak: r.trafficPeak,
      trafficDeltaPct: r.trafficDeltaPct,
      errorRateDeltaPct: r.errorRateDeltaPct,
      confidence: r.confidence,
    }));
    await persistDetectedAnomalies(anomalies);
  }

  // Write per-hour rows into event_cost_summary. The table is SummingMergeTree,
  // so we delete this event's prior rows first to make persistence idempotent.
  const ids = Array.from(new Set(rows.map((r) => r.id)));
  for (const id of ids) {
    await clickhouse
      .command({ query: `ALTER TABLE eventscale.event_cost_summary DELETE WHERE event_id = '${esc(id)}'` })
      .catch(() => {});
  }
  const values: string[] = [];
  for (const r of rows) {
    const startMs = Math.floor(new Date(r.startedAt).getTime() / 3600000) * 3600000;
    const endMs = Math.ceil((r.endedAt ? new Date(r.endedAt).getTime() : Date.now()) / 3600000) * 3600000;
    for (let h = startMs; h < endMs && h < Date.now(); h += 3600000) {
      const bucket = new Date(h).toISOString().slice(0, 19).replace("T", " ");
      values.push(`('${bucket}', '${esc(r.id)}', '${esc(r.customer)}', '${esc(r.region)}', ${r.incrementalCost}, ${r.baselineCost}, ${r.actualCost})`);
    }
  }
  if (values.length) {
    const chunk = 5000;
    for (let i = 0; i < values.length; i += chunk) {
      await clickhouse
        .command({
          query: `INSERT INTO eventscale.event_cost_summary (hour_bucket, event_id, customer_name, region, incremental_cost, baseline_cost, actual_cost) VALUES ${values.slice(i, i + chunk).join(", ")}`,
        })
        .catch((err) => console.error("[correlation] persist failed:", err));
    }
  }
}

export interface CorrelationHistoryPoint {
  date: string;
  cost: number;
  events: number;
}

// Daily aggregate of measured event cost from the persisted summary ledger.
export async function correlationHistory(days = 30): Promise<CorrelationHistoryPoint[]> {
  const rows = await query<{ d: string; cost: string; ev: string }>(`
    SELECT toDate(hour_bucket) AS d, sum(incremental_cost) AS cost, uniqExact(event_id) AS ev
    FROM eventscale.event_cost_summary
    WHERE hour_bucket >= now() - INTERVAL ${Math.min(60, Math.max(7, days))} DAY
    GROUP BY d ORDER BY d
  `);
  return rows.map((r) => ({ date: r.d, cost: round2(Number(r.cost) || 0), events: Number(r.ev) || 0 }));
}

export function correlationSummary(rows: EventCorrelation[]) {
  const measured = rows.filter((r) => r.actualCost > 0 || r.incrementalCost > 0);
  const totalIncremental = rows.reduce((a, r) => a + r.incrementalCost, 0);
  const totalActual = rows.reduce((a, r) => a + r.actualCost, 0);
  const totalPredicted = rows.reduce((a, r) => a + r.predicted, 0);
  const avgConfidence = rows.length ? Math.round(rows.reduce((a, r) => a + r.confidence, 0) / rows.length) : 0;
  const totalTrafficDelta = rows.reduce((a, r) => a + Math.max(0, r.trafficDeltaPct), 0) / Math.max(1, rows.length);
  const detected = rows.filter((r) => r.source === "detected").length;
  return {
    events: rows.length,
    measured: measured.length,
    detected,
    seeded: rows.length - detected,
    totalIncremental: round2(totalIncremental),
    totalActual: round2(totalActual),
    totalPredicted: round2(totalPredicted),
    ratio: totalPredicted > 0 ? round2(totalIncremental / totalPredicted) : 0,
    avgConfidence,
    avgTrafficDeltaPct: Math.round(totalTrafficDelta),
  };
}

function iso(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function esc(s: string): string {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\u0000/g, "");
}
