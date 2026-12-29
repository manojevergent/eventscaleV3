// Customer incremental cost on non-event hours.
//
// For each mapped customer:
//   - Hourly attributed cost comes from the cost ledger (resource_cost),
//     split across customers with the same attribution weights as Cost Explorer.
//   - "Normal" hourly baseline = median customer hourly cost over the 14 days
//     before the period (same 14-day median convention as event costing).
//   - Hours inside any mapped calendar event window for that customer
//     (including the event's pre/post buffers) are excluded as event-linked.
//   - Incremental cost = sum(max(0, hourly cost - baseline)) over the remaining
//     non-event hours.

import { chSelect } from "@/lib/clickhouse";
import {
  attributedCustomerHourlyCosts,
  chTimeToMs,
  type CustomerHourCostRow,
} from "@/lib/attributed-cost";

const HOUR_MS = 3600000;
const DAY_MS = 86400000;
const BASELINE_LOOKBACK_MS = 14 * DAY_MS;

export interface NonEventCustomerCost {
  customer: string;
  baselineHourlyUsd: number;
  nonEventIncrementalCostUsd: number;
  nonEventCostUsd: number;
  nonEventHours: number;
  eventLinkedHours: number;
  nonEventDays: number;
  eventDays: number;
}

export interface NonEventCostResult {
  periodStart: string;
  periodEnd: string;
  lookbackStart: string;
  customers: NonEventCustomerCost[];
  totals: {
    customers: number;
    nonEventIncrementalCostUsd: number;
    nonEventCostUsd: number;
    nonEventHours: number;
    nonEventDays: number;
  };
}

function formatChTime(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function parseCh(ms: string): number {
  return chTimeToMs(ms);
}

interface Interval {
  start: number;
  end: number;
}

function mergeIntervals(list: Interval[]): Interval[] {
  if (!list.length) return [];
  const sorted = [...list].sort((a, b) => a.start - b.start);
  const merged: Interval[] = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i];
    const last = merged[merged.length - 1];
    if (cur.start <= last.end) last.end = Math.max(last.end, cur.end);
    else merged.push({ ...cur });
  }
  return merged;
}

interface CalendarWindowRow {
  customer: string;
  starts_at: string;
  ends_at: string;
  pre_buffer_hours: string | number;
  post_buffer_hours: string | number;
}

async function loadEventWindows(fromMs: number, toMs: number): Promise<Map<string, Interval[]>> {
  const byCustomer = new Map<string, Interval[]>();
  try {
    // Query 2 days wider than the period so events just outside the range
    // still contribute their pre/post buffers (max 48h each).
    const rows = await chSelect<CalendarWindowRow>(
      `SELECT coalesce(nullIf(o.customer_name, ''), e.customer) AS customer,
              e.starts_at, e.ends_at,
              coalesce(e.pre_buffer_hours, 2) AS pre_buffer_hours,
              coalesce(e.post_buffer_hours, 1) AS post_buffer_hours
       FROM eventscale.google_calendar_events AS e FINAL
       LEFT JOIN (
         SELECT event_id, argMax(customer_name, updated_at) AS customer_name
         FROM eventscale.calendar_event_customers
         GROUP BY event_id
       ) AS o ON e.id = o.event_id
       WHERE coalesce(nullIf(o.customer_name, ''), e.customer) NOT IN ('', 'Unmapped', '__IGNORE__')
         AND e.ends_at >= {from:String} AND e.starts_at <= {to:String}`,
      {
        from: formatChTime(fromMs - 2 * DAY_MS),
        to: formatChTime(toMs + 2 * DAY_MS),
      }
    );
    for (const row of rows) {
      const customerKey = String(row.customer || "").trim().toLowerCase();
      if (!customerKey) continue;
      const pre = Math.max(0, Number(row.pre_buffer_hours) || 2);
      const post = Math.max(0, Number(row.post_buffer_hours) || 1);
      const start = parseCh(row.starts_at) - pre * HOUR_MS;
      const end = parseCh(row.ends_at) + post * HOUR_MS;
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
      if (end <= fromMs || start >= toMs) continue;
      const list = byCustomer.get(customerKey) || [];
      list.push({ start, end });
      byCustomer.set(customerKey, list);
    }
  } catch (err) {
    console.error("[non-event-cost] event window query failed:", err);
  }
  for (const [key, list] of byCustomer) byCustomer.set(key, mergeIntervals(list));
  return byCustomer;
}

async function loadCanonicalNames(): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    const rows = await chSelect<{ customer_key: string; display_name: string }>(
      `SELECT lower(trim(name)) AS customer_key, argMax(name, created_at) AS display_name
       FROM eventscale.customers FINAL
       WHERE name != ''
       GROUP BY customer_key`
    );
    for (const row of rows) {
      const key = String(row.customer_key || "").trim().toLowerCase();
      const name = String(row.display_name || "").trim();
      if (key && name) map.set(key, name);
    }
  } catch {
    // Fall back to ledger spelling.
  }
  return map;
}

const resultCache = new Map<string, { ts: number; data: NonEventCostResult }>();
const CACHE_TTL_MS = 2 * 60 * 1000;

export async function getNonEventIncrementalCost(opts: {
  fromMs: number;
  toMs: number;
  customer?: string;
}): Promise<NonEventCostResult> {
  const fromMs = opts.fromMs;
  const toMs = opts.toMs;
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) {
    throw new Error("Invalid non-event cost window");
  }
  const customerKey = String(opts.customer || "").trim().toLowerCase();
  const cacheKey = `${fromMs}|${toMs}|${customerKey}`;
  const cached = resultCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) return cached.data;

  const lookbackStartMs = fromMs - BASELINE_LOOKBACK_MS;
  const [rows, eventWindows, canonical] = await Promise.all([
    attributedCustomerHourlyCosts({
      fromMs: lookbackStartMs,
      toMs,
      customer: customerKey || undefined,
    }),
    loadEventWindows(fromMs, toMs),
    loadCanonicalNames(),
  ]);

  interface CustomerHours {
    all: Map<number, number>;
  }
  const hoursByCustomer = new Map<string, CustomerHours>();
  for (const row of rows as CustomerHourCostRow[]) {
    const ms = parseCh(row.hour);
    const key = String(row.customer || "").trim().toLowerCase();
    const cost = Number(row.cost) || 0;
    if (!key || !Number.isFinite(ms) || cost <= 0) continue;
    let entry = hoursByCustomer.get(key);
    if (!entry) {
      entry = { all: new Map() };
      hoursByCustomer.set(key, entry);
    }
    entry.all.set(ms, (entry.all.get(ms) || 0) + cost);
  }

  const customers: NonEventCustomerCost[] = [];
  for (const [key, entry] of hoursByCustomer) {
    const allHours = Array.from(entry.all.entries()).sort((a, b) => a[0] - b[0]);
    const periodHours = allHours.filter(([ms]) => ms >= fromMs && ms < toMs);
    if (!periodHours.length) continue;

    const baselineHours = allHours
      .filter(([ms]) => ms >= lookbackStartMs && ms < fromMs)
      .map(([, cost]) => cost)
      .sort((a, b) => a - b);
    const periodValues = periodHours.map(([, cost]) => cost).sort((a, b) => a - b);
    const baseline = baselineHours.length ? median(baselineHours) : median(periodValues);

    const intervals = eventWindows.get(key) || [];
    let intervalIdx = 0;
    let nonEventIncremental = 0;
    let nonEventCost = 0;
    let nonEventHours = 0;
    let eventLinkedHours = 0;
    const nonEventDaySet = new Set<string>();
    const eventDaySet = new Set<string>();

    for (const [hourMs, cost] of periodHours) {
      while (intervalIdx < intervals.length && intervals[intervalIdx].end <= hourMs) intervalIdx += 1;
      const linked =
        intervalIdx < intervals.length &&
        intervals[intervalIdx].start <= hourMs &&
        hourMs < intervals[intervalIdx].end;
      const dayKey = new Date(hourMs).toISOString().slice(0, 10);
      if (linked) {
        eventLinkedHours += 1;
        eventDaySet.add(dayKey);
      } else {
        nonEventHours += 1;
        nonEventCost += cost;
        if (cost > baseline) nonEventIncremental += cost - baseline;
        nonEventDaySet.add(dayKey);
      }
    }

    if (customerKey && key !== customerKey && customers.length > 0) continue;

    customers.push({
      customer: canonical.get(key) || key,
      baselineHourlyUsd: round2(baseline),
      nonEventIncrementalCostUsd: round2(nonEventIncremental),
      nonEventCostUsd: round2(nonEventCost),
      nonEventHours,
      eventLinkedHours,
      nonEventDays: nonEventDaySet.size,
      eventDays: eventDaySet.size,
    });
  }

  customers.sort((a, b) => b.nonEventIncrementalCostUsd - a.nonEventIncrementalCostUsd);

  const totals = {
    customers: customers.length,
    nonEventIncrementalCostUsd: round2(customers.reduce((s, c) => s + c.nonEventIncrementalCostUsd, 0)),
    nonEventCostUsd: round2(customers.reduce((s, c) => s + c.nonEventCostUsd, 0)),
    nonEventHours: customers.reduce((s, c) => s + c.nonEventHours, 0),
    nonEventDays: customers.reduce((s, c) => s + c.nonEventDays, 0),
  };

  const result: NonEventCostResult = {
    periodStart: new Date(fromMs).toISOString(),
    periodEnd: new Date(toMs).toISOString(),
    lookbackStart: new Date(lookbackStartMs).toISOString(),
    customers,
    totals,
  };

  if (resultCache.size > 30) resultCache.clear();
  resultCache.set(cacheKey, { ts: Date.now(), data: result });
  return result;
}
