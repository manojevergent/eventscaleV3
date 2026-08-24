// Event cost intelligence. Everything an event cost means after the anomaly
// detector has fired:
//   - per-event cost ledger, normalized to $/min so events of different
//     durations are comparable (event_cost_details, sliced by service)
//   - cost-per-event metrics, breakdowns and history
//   - live event cost meter for in-flight events
//   - event-cost forecasts (from the anomaly forecast engine) and a risk score
//     per event
//   - event-triggered budget impact alerts, per-event chargeback, cost-aware
//     SLOs and tag-based cost allocations
// The module owns the event_cost_details / event_cost_tags / event_cost_forecast
// / budget_impact / cost_allocations / slo_event_cost tables.

import { clickhouse } from "@/lib/clickhouse";
import { listDetectedAnomalies, type DetectedAnomaly } from "@/lib/anomaly";
import { listBudgets } from "@/lib/budgets";
import { getBillingConfig } from "@/lib/billing";
import { predictAnomalyWindows } from "@/lib/anomaly-forecast";
import { listSlos, type Slo } from "@/lib/slos";

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

async function query<T>(q: string): Promise<T[]> {
  try {
    const res = await clickhouse.query({ query: q, format: "JSONEachRow" });
    return (await res.json()) as T[];
  } catch (err) {
    console.error("[event-cost] query failed:", err);
    return [];
  }
}

async function command(q: string): Promise<void> {
  try {
    await clickhouse.command({ query: q });
  } catch (err) {
    console.error("[event-cost] command failed:", err);
  }
}

function esc(s: string): string {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\u0000/g, "");
}

function toCh(d: string | Date): string {
  return new Date(d).toISOString().slice(0, 19).replace("T", " ");
}

function nowCh(): string {
  return new Date().toISOString().slice(0, 19).replace("T", " ");
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function safePromise<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  return fn().catch((err) => {
    console.error(`[event-cost] ${fn.name} failed: ${err}`);
    return fallback;
  });
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function durationMin(a: DetectedAnomaly): number {
  const start = new Date(a.startedAt).getTime();
  const end = a.endedAt ? new Date(a.endedAt).getTime() : Date.now();
  return Math.max(1, Math.round((end - start) / 60000));
}

// ---------------------------------------------------------------------------
// Feature 1: per-event cost ledger, normalized to $/min, sliced by service
// ---------------------------------------------------------------------------

export interface LedgerServiceRow {
  service: string;
  hour: string;
  incrementalCost: number;
  baselineCost: number;
  actualCost: number;
  costPerMin: number;
}

// Measure one event against the real resource_cost ledger, grouped by service,
// using the same (dow, hod) seasonal baseline as the correlation feature.
async function serviceLedgerForEvent(a: DetectedAnomaly): Promise<LedgerServiceRow[]> {
  const startRaw = new Date(a.startedAt).getTime();
  let endRaw = a.endedAt ? new Date(a.endedAt).getTime() : Date.now();
  if (endRaw <= startRaw) endRaw = startRaw + 3600000;
  const startMs = Math.floor(startRaw / 3600000) * 3600000;
  const endMs = Math.ceil(endRaw / 3600000) * 3600000;
  const start = new Date(startMs);
  const end = new Date(endMs);

  const services = a.services.length ? a.services : [a.asset || "shared-infra"];
  const svcClause = services.map((s) => "'" + esc(s) + "'").join(",");

  const baseRows = await query<{ service: string; dow: string; hod: string; base: string }>(`
    SELECT service, toDayOfWeek(timestamp) AS dow, toHour(timestamp) AS hod, avg(cost_usd) AS base
    FROM eventscale.resource_cost
    WHERE region = '${esc(a.region)}' AND service IN (${svcClause})
      AND timestamp >= '${toCh(new Date(startMs - 14 * 86400000))}'
      AND timestamp < '${toCh(start)}'
    GROUP BY service, dow, hod
  `);
  const baselineByKey = new Map<string, number>();
  for (const r of baseRows) baselineByKey.set(r.service + ":" + r.dow + ":" + r.hod, Number(r.base) || 0);

  const actualRows = await query<{ service: string; hour: string; dow: string; hod: string; c: string }>(`
    SELECT service, toStartOfHour(timestamp) AS hour, toDayOfWeek(timestamp) AS dow, toHour(timestamp) AS hod, sum(cost_usd) AS c
    FROM eventscale.resource_cost
    WHERE region = '${esc(a.region)}' AND service IN (${svcClause})
      AND timestamp >= '${toCh(start)}' AND timestamp < '${toCh(end)}'
    GROUP BY service, hour, dow, hod ORDER BY hour
  `);

  const out: LedgerServiceRow[] = [];
  for (const r of actualRows) {
    const baseline = baselineByKey.get(r.service + ":" + r.dow + ":" + r.hod) ?? 0;
    const actual = Number(r.c) || 0;
    const incremental = Math.max(0, actual - baseline);
    out.push({
      service: r.service,
      hour: r.hour,
      incrementalCost: round2(incremental),
      baselineCost: round2(baseline),
      actualCost: round2(actual),
      costPerMin: round2(incremental / 60),
    });
  }
  return out;
}

// Write the per-service hourly ledger rows for every detected event. Idempotent:
// prior rows for those events are deleted first (SummingMergeTree).
export async function persistEventCostLedger(): Promise<number> {
  const anomalies = await listDetectedAnomalies();
  if (!anomalies.length) return 0;

  const allRows: Array<LedgerServiceRow & { eventId: string; customer: string; region: string; asset: string }> = [];
  for (const a of anomalies) {
    const rows = await serviceLedgerForEvent(a);
    if (rows.length === 0 && a.incrementalCost > 0) {
      // No ledger rows for this region yet — keep the event complete with a
      // single synthetic service row so it still shows up in cost views.
      allRows.push({
        eventId: a.id,
        customer: a.customer,
        region: a.region,
        asset: a.asset,
        service: a.asset || a.services[0] || "shared-infra",
        hour: toCh(a.startedAt),
        incrementalCost: round2(a.incrementalCost),
        baselineCost: round2(a.baselineCost),
        actualCost: round2(a.actualCost),
        costPerMin: round2(a.incrementalCost / 60),
      });
      continue;
    }
    allRows.push(
      ...rows.map((r) => ({
        ...r,
        eventId: a.id,
        customer: a.customer,
        region: a.region,
        asset: a.asset,
      }))
    );
  }
  if (!allRows.length) return 0;

  const ids = Array.from(new Set(anomalies.map((a) => a.id)));
  for (const id of ids) {
    await command(`ALTER TABLE eventscale.event_cost_details DELETE WHERE event_id = '${esc(id)}'`);
  }

  const values = allRows.map(
    (r) =>
      `('${esc(r.hour)}', '${esc(r.eventId)}', '${esc(r.customer)}', '${esc(r.region)}', '${esc(r.asset)}', '${esc(r.service)}', ${r.incrementalCost}, ${r.baselineCost}, ${r.actualCost})`
  );
  await insertDetails(values);
  return allRows.length;
}

// Bulk insert respecting the column order of event_cost_details.
async function insertDetails(values: string[]): Promise<void> {
  const chunk = 5000;
  for (let i = 0; i < values.length; i += chunk) {
    await command(
      `INSERT INTO eventscale.event_cost_details (hour_bucket, event_id, customer_name, region, asset, service, incremental_cost, baseline_cost, actual_cost) VALUES ${values
        .slice(i, i + chunk)
        .join(", ")}`
    );
  }
}

// ---------------------------------------------------------------------------
// Feature 2 + 3: cost-per-event metrics and breakdowns by service/customer/region
// ---------------------------------------------------------------------------

export interface EventCostMetrics {
  totalIncremental: number;
  totalActual: number;
  events: number;
  avgPerEvent: number;
  costPerMin: number;
  activeEvents: number;
  activeCost: number;
  topService: string | null;
  topRegion: string | null;
}

export async function eventCostMetrics(): Promise<EventCostMetrics> {
  const [agg, active, topService, topRegion] = await Promise.all([
    query<{ inc: string; act: string; ev: string }>(
      "SELECT sum(incremental_cost) AS inc, sum(actual_cost) AS act, uniqExact(event_id) AS ev FROM eventscale.event_cost_details"
    ),
    query<{ ev: string; cost: string }>(
      "SELECT count() AS ev, sum(incremental_cost) AS cost FROM eventscale.detected_events FINAL WHERE status = 'active'"
    ),
    query<{ service: string; cost: string }>(`
      SELECT service, sum(incremental_cost) AS cost FROM eventscale.event_cost_details
      GROUP BY service ORDER BY cost DESC LIMIT 1
    `),
    query<{ region: string; cost: string }>(`
      SELECT region, sum(incremental_cost) AS cost FROM eventscale.event_cost_details
      GROUP BY region ORDER BY cost DESC LIMIT 1
    `),
  ]);
  const totalIncremental = round2(Number(agg[0]?.inc) || 0);
  const events = Number(agg[0]?.ev) || 0;
  const mins = await durationTotal();
  return {
    totalIncremental,
    totalActual: round2(Number(agg[0]?.act) || 0),
    events,
    avgPerEvent: round2(totalIncremental / Math.max(1, events)),
    costPerMin: round2(totalIncremental / Math.max(1, mins)),
    activeEvents: Number(active[0]?.ev) || 0,
    activeCost: round2(Number(active[0]?.cost) || 0),
    topService: topService[0]?.service || null,
    topRegion: topRegion[0]?.region || null,
  };
}

async function durationTotal(): Promise<number> {
  const rows = await query<{ mins: string }>(
    "SELECT sum(greatest(1, toUInt64((if(isNull(ended_at), now(), ended_at) - started_at) / 60))) AS mins FROM eventscale.detected_events FINAL"
  );
  return Number(rows[0]?.mins) || 0;
}

export interface DimensionBreakdown {
  key: string;
  cost: number;
  events: number;
  costPerMin: number;
}

export interface EventCostBreakdown {
  byService: DimensionBreakdown[];
  byCustomer: DimensionBreakdown[];
  byRegion: DimensionBreakdown[];
  byAsset: DimensionBreakdown[];
}

export async function eventCostBreakdown(): Promise<EventCostBreakdown> {
  const [byService, byCustomer, byRegion, byAsset] = await Promise.all([
    groupDimension("service"),
    groupDimension("customer_name"),
    groupDimension("region"),
    groupDimension("asset"),
  ]);
  return { byService, byCustomer, byRegion, byAsset };
}

async function groupDimension(col: string): Promise<DimensionBreakdown[]> {
  const rows = await query<{ key: string; cost: string; ev: string }>(`
    SELECT ${col} AS key, sum(incremental_cost) AS cost, uniqExact(event_id) AS ev
    FROM eventscale.event_cost_details
    GROUP BY key ORDER BY cost DESC
  `);
  return rows.map((r) => ({
    key: r.key,
    cost: round2(Number(r.cost) || 0),
    events: Number(r.ev) || 0,
    costPerMin: round2((Number(r.cost) || 0) / 60),
  }));
}

// ---------------------------------------------------------------------------
// Feature 9: event cost history
// ---------------------------------------------------------------------------

export interface EventCostHistoryPoint {
  date: string;
  cost: number;
  events: number;
  costPerMin: number;
}

export async function eventCostHistory(days = 30): Promise<EventCostHistoryPoint[]> {
  const rows = await query<{ d: string; cost: string; ev: string; mins: string }>(`
    SELECT toDate(hour_bucket) AS d, sum(incremental_cost) AS cost, uniqExact(event_id) AS ev,
           sum(incremental_cost) / 1440 AS mins
    FROM eventscale.event_cost_details
    WHERE hour_bucket >= now() - INTERVAL ${Math.min(60, Math.max(7, days))} DAY
    GROUP BY d ORDER BY d
  `);
  return rows.map((r) => ({
    date: r.d,
    cost: round2(Number(r.cost) || 0),
    events: Number(r.ev) || 0,
    costPerMin: round2(Number(r.mins) || 0),
  }));
}

// ---------------------------------------------------------------------------
// Feature 10: live event cost meter
// ---------------------------------------------------------------------------

export interface LiveMeterEvent {
  eventId: string;
  customer: string;
  region: string;
  type: string;
  severity: string;
  startedAt: string;
  durationMin: number;
  costSoFar: number;
  ratePerMin: number;
  ratePerHour: number;
  projectedNextHour: number;
}

export interface LiveMeter {
  activeCount: number;
  totalRatePerMin: number;
  totalRatePerHour: number;
  projectedNextHour: number;
  events: LiveMeterEvent[];
}

export async function liveEventCostMeter(): Promise<LiveMeter> {
  const anomalies = (await listDetectedAnomalies()).filter((a) => a.status === "active");
  if (!anomalies.length) {
    return { activeCount: 0, totalRatePerMin: 0, totalRatePerHour: 0, projectedNextHour: 0, events: [] };
  }
  const ids = anomalies.map((a) => a.id);
  const costRows = await query<{ event_id: string; cost: string }>(`
    SELECT event_id, sum(incremental_cost) AS cost
    FROM eventscale.event_cost_details
    WHERE event_id IN (${ids.map((i) => "'" + esc(i) + "'").join(",")})
    GROUP BY event_id
  `);
  const costByEvent = new Map(costRows.map((r) => [r.event_id, Number(r.cost) || 0]));

  const events: LiveMeterEvent[] = anomalies.map((a) => {
    const mins = durationMin(a);
    const costSoFar = round2(costByEvent.get(a.id) ?? a.incrementalCost);
    const ratePerMin = round2(costSoFar / Math.max(1, mins));
    return {
      eventId: a.id,
      customer: a.customer,
      region: a.region,
      type: a.type,
      severity: a.severity,
      startedAt: a.startedAt,
      durationMin: mins,
      costSoFar,
      ratePerMin,
      ratePerHour: round2(ratePerMin * 60),
      projectedNextHour: round2(costSoFar + ratePerMin * 60),
    };
  });
  events.sort((x, y) => y.ratePerMin - x.ratePerMin);

  return {
    activeCount: events.length,
    totalRatePerMin: round2(events.reduce((s, e) => s + e.ratePerMin, 0)),
    totalRatePerHour: round2(events.reduce((s, e) => s + e.ratePerHour, 0)),
    projectedNextHour: round2(events.reduce((s, e) => s + e.projectedNextHour, 0)),
    events,
  };
}

// ---------------------------------------------------------------------------
// Feature 5: per-event chargeback
// ---------------------------------------------------------------------------

export interface ChargebackLine {
  eventId: string;
  customer: string;
  type: string;
  startedAt: string;
  eventCost: number;
  rate: number;
  amount: number;
}

export interface ChargebackOverview {
  enabled: boolean;
  rate: number;
  byEvent: ChargebackLine[];
  totals: { events: number; eventCost: number; amount: number };
}

export async function eventChargeback(): Promise<ChargebackOverview> {
  const config = await getBillingConfig();
  const enabled = String(config.chargeback_enabled || "true").toLowerCase() === "true";
  const rate = clamp(Number(config.chargeback_rate || 1), 0, 1);

  const rows = await query<{ event_id: string; customer_name: string; cost: string }>(`
    SELECT event_id, customer_name, sum(incremental_cost) AS cost
    FROM eventscale.event_cost_details
    GROUP BY event_id, customer_name ORDER BY cost DESC LIMIT 25
  `);
  const byEvent = rows.map((r) => ({
    eventId: r.event_id,
    customer: r.customer_name || "Platform",
    type: "cost-anomaly",
    startedAt: "",
    eventCost: round2(Number(r.cost) || 0),
    rate,
    amount: round2((Number(r.cost) || 0) * rate),
  }));

  // Enrich with type + start time from detected_events.
  const anomalies = await listDetectedAnomalies();
  const byId = new Map(anomalies.map((a) => [a.id, a]));
  for (const line of byEvent) {
    const a = byId.get(line.eventId);
    if (a) {
      line.type = a.type;
      line.startedAt = a.startedAt;
      line.customer = a.customer;
    }
  }
  byEvent.sort((a, b) => b.amount - a.amount);

  return {
    enabled,
    rate,
    byEvent,
    totals: {
      events: byEvent.length,
      eventCost: round2(byEvent.reduce((s, l) => s + l.eventCost, 0)),
      amount: round2(byEvent.reduce((s, l) => s + l.amount, 0)),
    },
  };
}

// ---------------------------------------------------------------------------
// Feature 6: event cost forecast (persists forecast windows)
// ---------------------------------------------------------------------------

export interface ForecastWindow {
  id: string;
  eventId: string;
  windowStart: string;
  windowEnd: string;
  region: string;
  asset: string;
  eventType: string;
  dayOfWeek: string;
  hour: number;
  predictedCost: number;
  confidence: number;
  recurrence: number;
}

export async function refreshEventForecast(horizonDays = 14): Promise<number> {
  const result = await predictAnomalyWindows(horizonDays);
  if (!result.windows.length) return 0;
  const now = nowCh();
  const values = result.windows
    .map((w) => {
      if (!w || !w.id || !w.startsAt) return null;
      return `('${esc(w.id)}', '${esc(w.eventType || "")}', '${toCh(w.startsAt)}', '${toCh(w.endsAt)}', '${esc(w.region)}', '${esc(w.asset)}', '${esc(w.eventType)}', '${esc(w.dayOfWeek)}', ${w.hour || 0}, ${w.expectedIncremental || 0}, ${w.confidence || 0}, ${w.recurrenceCount || 0}, '${now}')`;
    })
    .filter((v): v is string => v !== null);
  if (!values.length) return 0;
  for (let i = 0; i < values.length; i += 5000) {
    await command(
      `INSERT INTO eventscale.event_cost_forecast (id, event_id, window_start, window_end, region, asset, event_type, day_of_week, hour, predicted_cost, confidence, recurrence, generated_at) VALUES ${values
        .slice(i, i + 5000)
        .join(", ")}`
    );
  }
  return values.length;
}

export async function eventCostForecast(): Promise<{
  horizonDays: number;
  generatedAt: string;
  windows: ForecastWindow[];
  summary: { total: number; highConfidence: number; expectedCost: number };
}> {
  const rows = await query<Record<string, string>>(`
    SELECT id, event_id, window_start, window_end, region, asset, event_type, day_of_week, hour,
           predicted_cost, confidence, recurrence
    FROM eventscale.event_cost_forecast FINAL
    ORDER BY window_start LIMIT 12
  `);
  const windows: ForecastWindow[] = rows.map((r) => ({
    id: r.id,
    eventId: r.event_id || "",
    windowStart: r.window_start,
    windowEnd: r.window_end,
    region: r.region || "",
    asset: r.asset || "",
    eventType: r.event_type || "",
    dayOfWeek: r.day_of_week || "",
    hour: Number(r.hour) || 0,
    predictedCost: round2(Number(r.predicted_cost) || 0),
    confidence: Number(r.confidence) || 0,
    recurrence: Number(r.recurrence) || 0,
  }));
  return {
    horizonDays: 14,
    generatedAt: nowCh(),
    windows,
    summary: {
      total: windows.length,
      highConfidence: windows.filter((w) => w.confidence >= 70).length,
      expectedCost: round2(windows.reduce((s, w) => s + w.predictedCost, 0)),
    },
  };
}

// ---------------------------------------------------------------------------
// Feature 4: event-triggered budget impact alerts
// ---------------------------------------------------------------------------

export interface BudgetImpactAlert {
  budgetId: string;
  budgetName: string;
  budgetAmount: number;
  eventId: string;
  eventType: string;
  customer: string;
  impactCost: number;
  spendBeforePct: number;
  spendAfterPct: number;
  breached: boolean;
  atRisk: boolean;
}

export async function persistBudgetImpact(): Promise<BudgetImpactAlert[]> {
  const [budgets, anomalies] = await Promise.all([listBudgets(), listDetectedAnomalies()]);
  if (!budgets.length || !anomalies.length) return [];

  const top = anomalies.sort((a, b) => b.incrementalCost - a.incrementalCost).slice(0, 8);
  const alerts: BudgetImpactAlert[] = [];
  const now = nowCh();
  const values: string[] = [];

  for (const b of budgets) {
    for (const a of top) {
      const impact = a.incrementalCost;
      const spendBeforePct = b.amount > 0 ? (b.mtdSpend / b.amount) * 100 : 0;
      const spendAfterPct = b.amount > 0 ? ((b.mtdSpend + impact) / b.amount) * 100 : 0;
      const breached = spendAfterPct >= 100;
      const atRisk = !breached && spendAfterPct >= 85;
      alerts.push({
        budgetId: b.id,
        budgetName: b.name,
        budgetAmount: b.amount,
        eventId: a.id,
        eventType: a.type,
        customer: a.customer,
        impactCost: round2(impact),
        spendBeforePct: round2(spendBeforePct),
        spendAfterPct: round2(spendAfterPct),
        breached,
        atRisk,
      });
      values.push(
        `('${esc("bi_" + b.id + "_" + a.id)}', '${esc(b.id)}', '${esc(b.name)}', '${esc(a.id)}', '${esc(a.type)}', ${impact}, ${b.mtdSpend}, ${b.mtdSpend + impact}, ${round2(spendBeforePct)}, ${breached ? 1 : 0}, '${now}')`
      );
    }
  }

  for (const id of Array.from(new Set(top.map((a) => a.id)))) {
    await command(`ALTER TABLE eventscale.budget_impact DELETE WHERE event_id = '${esc(id)}'`);
  }
  for (let i = 0; i < values.length; i += 5000) {
    await command(
      `INSERT INTO eventscale.budget_impact (id, budget_id, budget_name, event_id, event_type, impact_cost, spend_before, spend_after, threshold_pct, breached, created_at) VALUES ${values
        .slice(i, i + 5000)
        .join(", ")}`
    );
  }
  return alerts.sort((a, b) => b.impactCost - a.impactCost);
}

export async function budgetImpactAlerts(): Promise<BudgetImpactAlert[]> {
  const rows = await query<Record<string, string>>(`
    SELECT budget_id, budget_name, event_id, event_type, impact_cost, spend_before, spend_after, threshold_pct, breached
    FROM eventscale.budget_impact FINAL
    ORDER BY impact_cost DESC LIMIT 20
  `);
  return rows.map((r) => ({
    budgetId: r.budget_id,
    budgetName: r.budget_name || "",
    budgetAmount: 0,
    eventId: r.event_id,
    eventType: r.event_type || "",
    customer: "",
    impactCost: round2(Number(r.impact_cost) || 0),
    spendBeforePct: round2(Number(r.spend_before) || 0),
    spendAfterPct: round2(Number(r.spend_after) || 0),
    breached: Number(r.breached) === 1,
    atRisk: Number(r.breached) !== 1 && Number(r.spend_after) >= 85,
  }));
}

// ---------------------------------------------------------------------------
// Feature 8: cost efficiency per event ($ per call)
// ---------------------------------------------------------------------------

export interface EventEfficiency {
  eventId: string;
  customer: string;
  type: string;
  region: string;
  cost: number;
  calls: number;
  costPerCall: number;
  costPerMillion: number;
  peakCpm: number;
  rating: "good" | "fair" | "poor";
}

export async function eventEfficiency(): Promise<EventEfficiency[]> {
  const anomalies = await listDetectedAnomalies();
  return anomalies
    .map((a) => {
      const mins = durationMin(a);
      const calls = Math.round((a.trafficPeak || 0) * mins);
      const cost = a.incrementalCost;
      const costPerCall = calls > 0 ? cost / calls : 0;
      const rating: EventEfficiency["rating"] = costPerCall === 0 ? "good" : costPerCall < 0.005 ? "good" : costPerCall < 0.02 ? "fair" : "poor";
      return {
        eventId: a.id,
        customer: a.customer,
        type: a.type,
        region: a.region,
        cost: round2(cost),
        calls,
        costPerCall: round2(costPerCall * 1000000) / 1000000,
        costPerMillion: round2(costPerCall * 1000000),
        peakCpm: a.trafficPeak,
        rating,
      };
    })
    .sort((x, y) => y.cost - x.cost);
}

// ---------------------------------------------------------------------------
// Feature 12: event cost risk score
// ---------------------------------------------------------------------------

export interface EventRisk {
  eventId: string;
  customer: string;
  type: string;
  region: string;
  severity: string;
  score: number;
  level: "low" | "medium" | "high";
  confidence: number;
  cost: number;
  errorDeltaPct: number;
  trafficDeltaPct: number;
}

export async function eventRiskScores(): Promise<EventRisk[]> {
  const anomalies = await listDetectedAnomalies();
  const maxCost = Math.max(1, ...anomalies.map((a) => a.incrementalCost));
  return anomalies
    .map((a) => {
      const severityScore = a.severity === "high" ? 80 : a.severity === "medium" ? 50 : 20;
      const costFactor = (a.incrementalCost / maxCost) * 100;
      const score = Math.round(
        clamp(0.3 * severityScore + 0.25 * costFactor + 0.2 * a.confidence + 0.15 * clamp(a.errorRateDeltaPct, 0, 100) + 0.1 * clamp(a.trafficDeltaPct, 0, 100), 0, 100)
      );
      return {
        eventId: a.id,
        customer: a.customer,
        type: a.type,
        region: a.region,
        severity: a.severity,
        score,
        level: score >= 70 ? ("high" as const) : score >= 45 ? ("medium" as const) : ("low" as const),
        confidence: a.confidence,
        cost: round2(a.incrementalCost),
        errorDeltaPct: a.errorRateDeltaPct,
        trafficDeltaPct: a.trafficDeltaPct,
      };
    })
    .sort((x, y) => y.score - x.score);
}

// ---------------------------------------------------------------------------
// Feature 11: cost-aware SLOs (events attach $ impact to SLO scopes)
// ---------------------------------------------------------------------------

export interface CostAwareSlo extends Slo {
  costImpact: number;
  costEvents: number;
  costStatus: "none" | "monitor" | "warning" | "critical";
}

// Match a detected event to the SLO scopes it belongs to.
function matchesSloScope(a: DetectedAnomaly, scope: string): boolean {
  if (scope === "Global") return true;
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const target = norm(scope);
  if (!target) return true;
  const haystack = norm(a.customer + " " + a.region + " " + a.asset + " " + a.services.join(" "));
  return haystack.includes(target);
}

export async function persistSloEventCost(): Promise<number> {
  const [slos, anomalies] = await Promise.all([listSlos(), listDetectedAnomalies()]);
  if (!slos.slos.length || !anomalies.length) return 0;

  const now = nowCh();
  const values: string[] = [];
  for (const s of slos.slos) {
    const matching = anomalies.filter((a) => matchesSloScope(a, s.scope));
    for (const a of matching) {
      values.push(
        `('${esc(a.id)}', '${esc(s.id)}', '${esc(s.name)}', '${esc(s.sli)}', '${esc(s.scope)}', ${a.incrementalCost}, ${durationMin(a)}, '${now}')`
      );
    }
  }

  const ids = Array.from(new Set(slos.slos.map((s) => s.id)));
  for (const sid of ids) {
    await command(`ALTER TABLE eventscale.slo_event_cost DELETE WHERE slo_id = '${esc(sid)}'`);
  }
  for (let i = 0; i < values.length; i += 5000) {
    await command(
      `INSERT INTO eventscale.slo_event_cost (event_id, slo_id, slo_name, sli, scope, incremental_cost, duration_min, created_at) VALUES ${values
        .slice(i, i + 5000)
        .join(", ")}`
    );
  }
  return values.length;
}

export async function costAwareSlos(): Promise<CostAwareSlo[]> {
  const [{ slos }, costRows] = await Promise.all([
    listSlos(),
    query<{ slo_id: string; cost: string; ev: string }>(`
      SELECT slo_id, sum(incremental_cost) AS cost, uniqExact(event_id) AS ev
      FROM eventscale.slo_event_cost
      GROUP BY slo_id
    `),
  ]);
  const costBySlo = new Map(costRows.map((r) => [r.slo_id, { cost: Number(r.cost) || 0, ev: Number(r.ev) || 0 }]));
  return slos.map((s) => {
    const c = costBySlo.get(s.id) || { cost: 0, ev: 0 };
    const shareOfBudget = s.errorBudgetPct > 0 ? (c.cost / Math.max(1, s.errorBudgetPct)) * 10 : 0;
    const costStatus: CostAwareSlo["costStatus"] = c.cost === 0 ? "none" : shareOfBudget > 60 ? "critical" : shareOfBudget > 25 ? "warning" : "monitor";
    return { ...s, costImpact: round2(c.cost), costEvents: c.ev, costStatus };
  });
}

// ---------------------------------------------------------------------------
// Feature 13 + 14: event cost tags and tag-based allocations
// ---------------------------------------------------------------------------

export interface EventTag {
  eventId: string;
  key: string;
  value: string;
}

export async function eventTags(eventId?: string): Promise<EventTag[]> {
  const where = eventId ? `WHERE event_id = '${esc(eventId)}'` : "";
  const rows = await query<{ event_id: string; key: string; value: string }>(`
    SELECT event_id, key, value FROM eventscale.event_cost_tags FINAL ${where} ORDER BY event_id, key
  `);
  return rows.map((r) => ({ eventId: r.event_id, key: r.key, value: r.value }));
}

export async function addEventTags(eventId: string, tags: Record<string, string>): Promise<EventTag[]> {
  const entries = Object.entries(tags).filter(([, v]) => v.trim() !== "");
  if (!entries.length) return eventTags(eventId);
  const now = nowCh();
  const values = entries
    .map(([k, v]) => `('${esc(eventId)}', '${esc(k)}', '${esc(v)}', '${now}')`)
    .join(", ");
  await command(
    `INSERT INTO eventscale.event_cost_tags (event_id, key, value, created_at) VALUES ${values}`
  );
  await persistAllocations(eventId);
  return eventTags(eventId);
}

export async function removeEventTag(eventId: string, key: string): Promise<void> {
  await command(`ALTER TABLE eventscale.event_cost_tags DELETE WHERE event_id = '${esc(eventId)}' AND key = '${esc(key)}'`);
  await persistAllocations(eventId);
}

// Every tag on an event allocates the event's full incremental cost to that
// dimension (so each tag axis is a complete attribution view).
export async function persistAllocations(eventId?: string): Promise<number> {
  const tags = await eventTags(eventId);
  if (!tags.length) return 0;
  const ids = Array.from(new Set(tags.map((t) => t.eventId)));
  const costRows = await query<{ event_id: string; cost: string }>(`
    SELECT event_id, sum(incremental_cost) AS cost
    FROM eventscale.event_cost_details
    WHERE event_id IN (${ids.map((i) => "'" + esc(i) + "'").join(",")})
    GROUP BY event_id
  `);
  const costByEvent = new Map<string, number>();
  for (const r of costRows) costByEvent.set(r.event_id, Number(r.cost) || 0);

  const now = nowCh();
  const values = tags
    .map((t) => `('${esc(t.eventId)}', '${esc(t.key)}', '${esc(t.value)}', ${costByEvent.get(t.eventId) ?? 0}, '${now}')`)
    .join(", ");
  for (const id of ids) {
    await command(`ALTER TABLE eventscale.cost_allocations DELETE WHERE event_id = '${esc(id)}'`);
  }
  await command(
    `INSERT INTO eventscale.cost_allocations (event_id, tag_key, tag_value, amount, created_at) VALUES ${values}`
  );
  return values.length;
}

export interface CostAllocation {
  key: string;
  value: string;
  amount: number;
  events: number;
}

export async function costAllocations(): Promise<{ allocations: CostAllocation[]; total: number }> {
  const rows = await query<{ key: string; value: string; amount: string; ev: string }>(`
    SELECT tag_key AS key, tag_value AS value, sum(amount) AS amount, uniqExact(event_id) AS ev
    FROM eventscale.cost_allocations
    GROUP BY tag_key, tag_value ORDER BY amount DESC
  `);
  const allocations = rows.map((r) => ({
    key: r.key,
    value: r.value,
    amount: round2(Number(r.amount) || 0),
    events: Number(r.ev) || 0,
  }));
  return { allocations, total: round2(allocations.reduce((s, a) => s + a.amount, 0)) };
}

// ---------------------------------------------------------------------------
// Feature 7: event debrief / postmortem
// ---------------------------------------------------------------------------

export interface EventDebrief {
  eventId: string;
  type: string;
  customer: string;
  region: string;
  asset: string;
  services: string[];
  severity: string;
  summary: string;
  startedAt: string;
  endedAt: string | null;
  durationMin: number;
  predicted: number;
  baselineCost: number;
  actualCost: number;
  incrementalCost: number;
  deltaPct: number;
  confidence: number;
  riskScore: number;
  riskLevel: string;
  costPerMin: number;
  topService: string | null;
  tags: EventTag[];
  recommendation: string;
}

export async function eventDebrief(eventId: string): Promise<EventDebrief | null> {
  const anomalies = await listDetectedAnomalies();
  const a = anomalies.find((x) => x.id === eventId);
  if (!a) return null;

  const [serviceRows, tags] = await Promise.all([
    query<{ service: string; cost: string }>(`
      SELECT service, sum(incremental_cost) AS cost
      FROM eventscale.event_cost_details
      WHERE event_id = '${esc(eventId)}'
      GROUP BY service ORDER BY cost DESC LIMIT 1
    `),
    eventTags(eventId),
  ]);

  const risk = await eventRiskScores();
  const riskRow = risk.find((r) => r.eventId === eventId);

  const recommendation =
    a.type === "cost-anomaly"
      ? `Rightsize ${a.asset || a.services[0] || "the affected service"} in ${a.region} and pin capacity ahead of ${a.region} peak hours to avoid repeat ${fmtDollar(a.incrementalCost)} cost anomalies.`
      : a.type === "traffic-spike"
        ? `Warm auto-scaling ahead of ${a.customer} peak traffic in ${a.region}; last spike hit ${fmtNum(a.trafficPeak)} calls/min.`
        : `Review the ${a.type} window in ${a.region} — ${fmtDollar(a.incrementalCost)} of incremental cost needs attribution.`;

  return {
    eventId: a.id,
    type: a.type,
    customer: a.customer,
    region: a.region,
    asset: a.asset,
    services: a.services,
    severity: a.severity,
    summary: a.summary,
    startedAt: a.startedAt,
    endedAt: a.endedAt,
    durationMin: durationMin(a),
    predicted: round2(a.predicted),
    baselineCost: round2(a.baselineCost),
    actualCost: round2(a.actualCost),
    incrementalCost: round2(a.incrementalCost),
    deltaPct: a.deltaPct,
    confidence: a.confidence,
    riskScore: riskRow?.score ?? 0,
    riskLevel: riskRow?.level ?? "low",
    costPerMin: round2(a.incrementalCost / Math.max(1, durationMin(a))),
    topService: serviceRows[0]?.service || null,
    tags,
    recommendation,
  };
}

// ---------------------------------------------------------------------------
// Recent event ledger rows (table on the overview page)
// ---------------------------------------------------------------------------

export interface RecentEventRow {
  eventId: string;
  customer: string;
  type: string;
  region: string;
  severity: string;
  status: string;
  startedAt: string;
  durationMin: number;
  incrementalCost: number;
  costPerMin: number;
  confidence: number;
  services: number;
}

export async function recentEvents(limit = 30): Promise<RecentEventRow[]> {
  const anomalies = await listDetectedAnomalies();
  const rows = anomalies.slice(0, limit);
  const ids = rows.map((a) => a.id);
  const detailRows = ids.length
    ? await query<{ event_id: string; cost: string; svc: string }>(`
        SELECT event_id, sum(incremental_cost) AS cost, uniqExact(service) AS svc
        FROM eventscale.event_cost_details
        WHERE event_id IN (${ids.map((i) => "'" + esc(i) + "'").join(",")})
        GROUP BY event_id
      `)
    : [];
  const detailByEvent = new Map(detailRows.map((r) => [r.event_id, r]));
  return rows.map((a) => {
    const d = detailByEvent.get(a.id);
    const mins = durationMin(a);
    return {
      eventId: a.id,
      customer: a.customer,
      type: a.type,
      region: a.region,
      severity: a.severity,
      status: a.status,
      startedAt: a.startedAt,
      durationMin: mins,
      incrementalCost: round2(d ? Number(d.cost) : a.incrementalCost),
      costPerMin: round2((d ? Number(d.cost) : a.incrementalCost) / Math.max(1, mins)),
      confidence: a.confidence,
      services: d ? Number(d.svc) : a.services.length,
    };
  });
}

// ---------------------------------------------------------------------------
// Refresh: persist every derived table in dependency order.
// ---------------------------------------------------------------------------

export async function refreshEventCostInsights(): Promise<{
  ledgerRows: number;
  forecastWindows: number;
  budgetAlerts: number;
  sloRows: number;
  allocations: number;
}> {
  const [ledgerRows, forecastWindows, budgetAlerts, sloRows, allocations] = await Promise.all([
    persistEventCostLedger(),
    refreshEventForecast(),
    persistBudgetImpact().then((alerts) => alerts.length),
    persistSloEventCost(),
    persistAllocations(),
  ]);
  return { ledgerRows, forecastWindows, budgetAlerts, sloRows, allocations };
}

// Full overview payload for the cost insights API.
export async function eventCostOverview(): Promise<Record<string, unknown>> {
  const metrics = await safePromise(() => eventCostMetrics() as any, {
    totalIncremental: 0, totalActual: 0, events: 0, avgPerEvent: 0, costPerMin: 0, activeEvents: 0, activeCost: 0, topService: null as string | null, topRegion: null as string | null,
  });
  const breakdown = await safePromise(() => eventCostBreakdown() as any, { byService: [] as any[], byCustomer: [] as any[], byRegion: [] as any[], byAsset: [] as any[] });
  const history = await safePromise(() => eventCostHistory() as any, [] as any[]);
  const meter = await safePromise(() => liveEventCostMeter() as any, { activeCount: 0, totalRatePerMin: 0, totalRatePerHour: 0, projectedNextHour: 0, events: [] as any[] });
  const chargeback = await safePromise(() => eventChargeback() as any, { enabled: false, rate: 1, byEvent: [] as any[], totals: { events: 0, eventCost: 0, amount: 0 } });
  const forecast = await safePromise(() => eventCostForecast() as any, { horizonDays: 14, generatedAt: nowCh(), windows: [] as any[], summary: { total: 0, highConfidence: 0, expectedCost: 0 } });
  const budgetAlerts = await safePromise(() => budgetImpactAlerts() as any, { enabled: false, rate: 1, byEvent: [] as any[], totals: { events: 0, eventCost: 0, amount: 0 } });
  const efficiencies = await safePromise(() => eventEfficiency() as any, [] as any[]);
  const riskScores = await safePromise(() => eventRiskScores() as any, [] as any[]);
  const slos = await safePromise(() => costAwareSlos() as any, [] as any[]);
  const allocations = await safePromise(() => costAllocations() as any, { allocations: [] as any[], total: 0 });
  const tags = await safePromise(() => eventTags() as any, [] as any[]);
  const ledger = await safePromise(() => recentEvents() as any, [] as any[]);
  return {
    generatedAt: nowCh(),
    metrics,
    breakdown,
    history,
    meter,
    chargeback,
    forecast,
    budgetAlerts,
    efficiencies,
    riskScores,
    slos,
    allocations,
    tags,
    ledger,
  };
}

function fmtDollar(n: number): string {
  return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function fmtNum(n: number): string {
  if (n >= 1000000) return (n / 1000000).toFixed(1) + "M";
  if (n >= 1000) return Math.round(n / 1000) + "k";
  return String(n);
}
