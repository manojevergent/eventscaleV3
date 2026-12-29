// API traffic split for an event window, measured from the New Relic hourly
// request ledger (eventscale.newrelic_metrics).
//
// Endpoint classification is intentionally simple and deterministic:
//   READ  -> endpoint name starts with "get" (case-insensitive)
//   WRITE -> every other endpoint
//
// Each ledger row stores calls_per_minute for an hourly bucket, so the number
// of requests represented by a row is calls_per_minute * 60.

import { chSelect } from "@/lib/clickhouse";
import { queryLiveTrafficByCustomerEndpoint } from "@/lib/newrelic-live-traffic";

const HOUR_MS = 3600000;
const DAY_MS = 86400000;
const LIVE_RETENTION_MS = 30 * DAY_MS;

export type ApiOperation = "read" | "write";

export interface TrafficSplitEndpoint {
  endpoint: string;
  operation: ApiOperation;
  requests: number;
  /** Share of this customer's total requests in the window (%). */
  sharePct: number;
}

export interface TrafficSplitCustomer {
  customer: string;
  readRequests: number;
  writeRequests: number;
  totalRequests: number;
  readPct: number;
  writePct: number;
  endpoints: TrafficSplitEndpoint[];
}

export interface TrafficSplitEndpointRow {
  customer: string;
  endpoint: string;
  operation: ApiOperation;
  requests: number;
  /** Share of the customer's total requests in the window (%). */
  sharePct: number;
}

export interface EventTrafficSummary {
  totalRequests: number;
  readRequests: number;
  writeRequests: number;
  readPct: number;
  writePct: number;
  customers: number;
  endpoints: number;
  hasData: boolean;
}

export type TrafficSplitSource = "newrelic-live" | "newrelic-metrics";

export interface EventTrafficSplit extends EventTrafficSummary {
  source: TrafficSplitSource;
  windowStart: string;
  windowEnd: string;
  windowHours: number;
  customerRows: TrafficSplitCustomer[];
  endpointRows: TrafficSplitEndpointRow[];
}

export interface TrafficWindow {
  id: string;
  startMs: number;
  endMs: number;
  /** Restrict the summary to the customer the event belongs to. */
  customer?: string;
}

function pct(part: number, total: number): number {
  if (!total) return 0;
  return Math.round((part / total) * 1000) / 10;
}

export function normalizeEndpoint(raw: string): string {
  const cleaned = String(raw || "").trim().split(/[?#]/)[0];
  if (!cleaned) return "(unknown)";
  const segments = cleaned.split("/").map((s) => s.trim()).filter(Boolean);
  return (segments.length ? segments[segments.length - 1] : cleaned) || "(unknown)";
}

export function classifyApiOperation(endpoint: string): ApiOperation {
  return /^get/i.test(normalizeEndpoint(endpoint)) ? "read" : "write";
}

function formatChTime(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

function parseChTime(raw: string): number {
  const s = String(raw || "").trim();
  if (!s) return NaN;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(s)) {
    return new Date(s.slice(0, 19).replace(" ", "T") + "Z").getTime();
  }
  return new Date(s).getTime();
}

function emptySplit(startMs: number, endMs: number, source: TrafficSplitSource = "newrelic-metrics"): EventTrafficSplit {
  return {
    source,
    windowStart: Number.isFinite(startMs) ? new Date(startMs).toISOString() : "",
    windowEnd: Number.isFinite(endMs) ? new Date(endMs).toISOString() : "",
    windowHours: Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.max(0, Math.round(((endMs - startMs) / HOUR_MS) * 100) / 100) : 0,
    totalRequests: 0,
    readRequests: 0,
    writeRequests: 0,
    readPct: 0,
    writePct: 0,
    customers: 0,
    endpoints: 0,
    hasData: false,
    customerRows: [],
    endpointRows: [],
  };
}

async function canonicalCustomerNames(): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    const rows = await chSelect<{ customer_key: string; display_name: string; display_aliases: string }>(
      `SELECT lower(trim(name)) AS customer_key,
              argMax(name, created_at) AS display_name,
              argMax(aliases, created_at) AS display_aliases
       FROM eventscale.customers FINAL
       WHERE name != ''
       GROUP BY customer_key`
    );
    for (const row of rows) {
      const key = String(row.customer_key || "").trim().toLowerCase();
      const name = String(row.display_name || "").trim();
      if (key && name) map.set(key, name);
      if (!name) continue;
      try {
        const aliases = JSON.parse(String(row.display_aliases || "[]"));
        if (Array.isArray(aliases)) {
          for (const rawAlias of aliases) {
            const alias = String(rawAlias || "").trim().toLowerCase();
            if (alias && !map.has(alias)) map.set(alias, name);
            const compact = alias.replace(/[^a-z0-9]/g, "");
            if (compact && !map.has(compact)) map.set(compact, name);
          }
        }
      } catch {
        // Ignore malformed alias JSON.
      }
    }
  } catch {
    // Customer table is optional; fall back to the ledger spelling.
  }
  return map;
}

function matchesCustomer(rawCustomer: string, targetCustomer: string | undefined, canonical: Map<string, string>): boolean {
  const target = String(targetCustomer || "").trim().toLowerCase();
  if (!target) return true;
  const key = String(rawCustomer || "").trim().toLowerCase();
  if (!key) return false;
  if (key === target) return true;
  const rawCanonical = (canonical.get(key) || "").trim().toLowerCase();
  const targetCanonical = (canonical.get(target) || "").trim().toLowerCase();
  if (rawCanonical && (rawCanonical === target || (targetCanonical && rawCanonical === targetCanonical))) return true;
  return false;
}

interface EndpointAcc {
  endpoint: string;
  operation: ApiOperation;
  requests: number;
}

interface CustomerAcc {
  names: Map<string, number>;
  readRequests: number;
  writeRequests: number;
  endpoints: Map<string, EndpointAcc>;
}

interface TrafficInputRow {
  customer: string;
  endpoint: string;
  requests: number;
}

function buildTrafficSplit(
  rows: TrafficInputRow[],
  startMs: number,
  endMs: number,
  canonical: Map<string, string>,
  source: TrafficSplitSource,
  customerFilter?: string
): EventTrafficSplit {
  const byCustomer = new Map<string, CustomerAcc>();

  for (const row of rows) {
    const rawCustomer = String(row.customer || "").trim();
    const customerKey = rawCustomer.toLowerCase();
    const requests = Number(row.requests) || 0;
    if (!customerKey || requests <= 0) continue;
    if (!matchesCustomer(rawCustomer, customerFilter, canonical)) continue;

    const displayEndpoint = normalizeEndpoint(String(row.endpoint || ""));
    const endpointKey = displayEndpoint.toLowerCase();
    const operation = classifyApiOperation(displayEndpoint);

    let customer = byCustomer.get(customerKey);
    if (!customer) {
      customer = { names: new Map(), readRequests: 0, writeRequests: 0, endpoints: new Map() };
      byCustomer.set(customerKey, customer);
    }
    customer.names.set(rawCustomer, (customer.names.get(rawCustomer) || 0) + requests);
    if (operation === "read") customer.readRequests += requests;
    else customer.writeRequests += requests;

    const endpoint = customer.endpoints.get(endpointKey);
    if (endpoint) {
      endpoint.requests += requests;
    } else {
      customer.endpoints.set(endpointKey, { endpoint: displayEndpoint, operation, requests });
    }
  }

  let totalRead = 0;
  let totalWrite = 0;
  const allEndpointKeys = new Set<string>();

  const customerRows: TrafficSplitCustomer[] = Array.from(byCustomer.entries()).map(([key, acc]) => {
    const total = acc.readRequests + acc.writeRequests;
    totalRead += acc.readRequests;
    totalWrite += acc.writeRequests;

    const customer =
      canonical.get(key) ||
      Array.from(acc.names.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ||
      key;

    const endpoints: TrafficSplitEndpoint[] = Array.from(acc.endpoints.entries())
      .map(([endpointKey, e]) => {
        allEndpointKeys.add(endpointKey);
        return {
          endpoint: e.endpoint,
          operation: e.operation,
          requests: Math.round(e.requests),
          sharePct: pct(e.requests, total),
        };
      })
      .sort((a, b) => b.requests - a.requests);

    return {
      customer,
      readRequests: Math.round(acc.readRequests),
      writeRequests: Math.round(acc.writeRequests),
      totalRequests: Math.round(total),
      readPct: pct(acc.readRequests, total),
      writePct: pct(acc.writeRequests, total),
      endpoints,
    };
  });

  customerRows.sort((a, b) => b.totalRequests - a.totalRequests);

  const endpointRows: TrafficSplitEndpointRow[] = customerRows
    .flatMap((c) =>
      c.endpoints.map((e) => ({
        customer: c.customer,
        endpoint: e.endpoint,
        operation: e.operation,
        requests: e.requests,
        sharePct: e.sharePct,
      }))
    )
    .sort((a, b) => b.requests - a.requests);

  const totalRequests = totalRead + totalWrite;
  const split = emptySplit(startMs, endMs, source);
  return {
    ...split,
    totalRequests: Math.round(totalRequests),
    readRequests: Math.round(totalRead),
    writeRequests: Math.round(totalWrite),
    readPct: pct(totalRead, totalRequests),
    writePct: pct(totalWrite, totalRequests),
    customers: customerRows.length,
    endpoints: allEndpointKeys.size,
    hasData: totalRequests > 0,
    customerRows,
    endpointRows,
  };
}

/**
 * Compute the per-customer and per-endpoint read/write request split for a
 * window. Recent windows are queried live from New Relic (authoritative and
 * includes every customer/endpoint); older windows use the hourly ClickHouse
 * ledger.
 */
export async function getTrafficSplit(
  startMs: number,
  endMs: number,
  customer?: string
): Promise<EventTrafficSplit> {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return emptySplit(startMs, endMs);
  }

  const now = Date.now();
  const effectiveEnd = Math.min(endMs, now);
  const shouldTryLive =
    startMs < effectiveEnd &&
    startMs < now &&
    endMs > now - LIVE_RETENTION_MS;

  const [ledgerRows, canonical, live] = await Promise.all([
    chSelect<{ customer_name: string; transaction_name: string; cpm: string }>(
      `SELECT customer_name, transaction_name, sum(calls_per_minute) AS cpm
       FROM eventscale.newrelic_metrics
       WHERE timestamp >= {start:String} AND timestamp < {end:String}
       GROUP BY customer_name, transaction_name`,
      { start: formatChTime(startMs), end: formatChTime(endMs) }
    ),
    canonicalCustomerNames(),
    shouldTryLive
      ? queryLiveTrafficByCustomerEndpoint(startMs, effectiveEnd, customer).catch((err) => ({
          ok: false,
          rows: [],
          totalRequests: 0,
          matchedRequests: 0,
          error: err instanceof Error ? err.message : String(err),
        }))
      : Promise.resolve(null),
  ]);

  const ledgerInputs: TrafficInputRow[] = ledgerRows.map((row) => ({
    customer: String(row.customer_name || ""),
    endpoint: String(row.transaction_name || ""),
    requests: (Number(row.cpm) || 0) * 60,
  }));

  if (live?.ok && live.rows.length) {
    const liveSplit = buildTrafficSplit(live.rows, startMs, endMs, canonical, "newrelic-live", customer);
    if (liveSplit.hasData || !customer) return liveSplit;
    const ledgerSplit = buildTrafficSplit(ledgerInputs, startMs, endMs, canonical, "newrelic-metrics", customer);
    return ledgerSplit.hasData ? ledgerSplit : liveSplit;
  }
  if (live && !live.ok) {
    console.warn("[traffic-split] live New Relic query unavailable, using ledger:", live.error);
  }

  return buildTrafficSplit(ledgerInputs, startMs, endMs, canonical, "newrelic-metrics", customer);
}

/** Compact read/write summary from the live New Relic query (for event cards). */
export async function getLiveTrafficSummary(
  startMs: number,
  endMs: number,
  customer?: string
): Promise<EventTrafficSummary | null> {
  const now = Date.now();
  const effectiveEnd = Math.min(endMs, now);
  if (!Number.isFinite(startMs) || !Number.isFinite(effectiveEnd) || effectiveEnd <= startMs) return null;

  const [live, canonical] = await Promise.all([
    queryLiveTrafficByCustomerEndpoint(startMs, effectiveEnd, customer).catch(() => null),
    canonicalCustomerNames(),
  ]);
  if (!live?.ok || !live.rows.length) return null;

  let read = 0;
  let write = 0;
  const customers = new Set<string>();
  const endpoints = new Set<string>();
  for (const row of live.rows) {
    if (!matchesCustomer(row.customer, customer, canonical)) continue;
    const endpoint = normalizeEndpoint(row.endpoint);
    if (classifyApiOperation(endpoint) === "read") read += row.requests;
    else write += row.requests;
    customers.add(row.customer.toLowerCase());
    endpoints.add(endpoint.toLowerCase());
  }
  const total = read + write;
  if (total <= 0) return null;
  return {
    totalRequests: Math.round(total),
    readRequests: Math.round(read),
    writeRequests: Math.round(write),
    readPct: pct(read, total),
    writePct: pct(write, total),
    customers: customers.size,
    endpoints: endpoints.size,
    hasData: true,
  };
}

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

/**
 * Lightweight read/write summary for many event windows in one ClickHouse
 * scan. Used by the Events page list so cards can show the split without one
 * API request per card.
 */
export async function getTrafficSummariesForWindows(
  windows: TrafficWindow[]
): Promise<Record<string, EventTrafficSummary>> {
  const valid = windows.filter(
    (w) => Number.isFinite(w.startMs) && Number.isFinite(w.endMs) && w.endMs > w.startMs
  );
  if (!valid.length) return {};

  const minStart = Math.min(...valid.map((w) => w.startMs));
  const maxEnd = Math.max(...valid.map((w) => w.endMs));

  let rows: Array<{ timestamp: string; customer_name: string; transaction_name: string; cpm: string }>;
  let canonical: Map<string, string>;
  try {
    [rows, canonical] = await Promise.all([
      chSelect<{ timestamp: string; customer_name: string; transaction_name: string; cpm: string }>(
        `SELECT timestamp, customer_name, transaction_name, sum(calls_per_minute) AS cpm
         FROM eventscale.newrelic_metrics
         WHERE timestamp >= {start:String} AND timestamp < {end:String}
         GROUP BY timestamp, customer_name, transaction_name
         ORDER BY timestamp`,
        { start: formatChTime(minStart), end: formatChTime(maxEnd) }
      ),
      canonicalCustomerNames(),
    ]);
  } catch (err) {
    console.error("[traffic-split] summary query failed:", err);
    return {};
  }

  interface ParsedRow {
    ms: number;
    customerKey: string;
    endpointKey: string;
    operation: ApiOperation;
    requests: number;
  }

  const parsed: ParsedRow[] = [];
  for (const row of rows) {
    const ms = parseChTime(row.timestamp);
    const customerKey = String(row.customer_name || "").trim().toLowerCase();
    const requests = (Number(row.cpm) || 0) * 60;
    if (!Number.isFinite(ms) || !customerKey || requests <= 0) continue;
    const endpoint = normalizeEndpoint(String(row.transaction_name || ""));
    parsed.push({
      ms,
      customerKey,
      endpointKey: endpoint.toLowerCase(),
      operation: classifyApiOperation(endpoint),
      requests,
    });
  }
  parsed.sort((a, b) => a.ms - b.ms);
  const times = parsed.map((r) => r.ms);

  const out: Record<string, EventTrafficSummary> = {};
  for (const w of valid) {
    const lo = lowerBound(times, w.startMs);
    const hi = lowerBound(times, w.endMs);
    let read = 0;
    let write = 0;
    const customers = new Set<string>();
    const endpoints = new Set<string>();
    for (let i = lo; i < hi; i++) {
      const r = parsed[i];
      if (!matchesCustomer(r.customerKey, w.customer, canonical)) continue;
      if (r.operation === "read") read += r.requests;
      else write += r.requests;
      customers.add(r.customerKey);
      endpoints.add(r.endpointKey);
    }
    const total = read + write;
    out[w.id] = {
      totalRequests: Math.round(total),
      readRequests: Math.round(read),
      writeRequests: Math.round(write),
      readPct: pct(read, total),
      writePct: pct(write, total),
      customers: customers.size,
      endpoints: endpoints.size,
      hasData: total > 0,
    };
  }
  return out;
}
