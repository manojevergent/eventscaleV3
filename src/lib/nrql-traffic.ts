// Configurable New Relic traffic query for customer ↔ event mapping.
//
// Endpoints carry the customer as the first path segment, e.g.
//   netflix/GetEntitlements
//   disney/AddSubscription
// The admin supplies a NRQL that FACETs on that endpoint dimension (or on a
// customer attribute directly). Facet values are mapped to customers with a
// configurable regex (default: first path segment), then traffic is
// aggregated per customer with min / avg / max.

import { chSelect, chExec } from "@/lib/clickhouse";
import { listAccounts } from "@/lib/accounts";
import { runNrql, type NrConfig } from "@/lib/providers/newrelic";

export interface NrTrafficConfig {
  // NRQL with optional {start} / {end} placeholders (UTC "YYYY-MM-DD HH:MM:SS").
  // If absent, SINCE/UNTIL are appended automatically. Must be SELECT/WITH.
  query: string;
  // Regex with a capture group extracting the customer from each facet value.
  customerRegex: string;
}

// Default: facet on the endpoint/transaction name. Works for endpoints shaped
// like "netflix/GetEntitlements" — the first path segment is the customer.
export const DEFAULT_NR_TRAFFIC: NrTrafficConfig = {
  query:
    "SELECT min(rate(count(*), 1 minute)) AS minRpm, average(rate(count(*), 1 minute)) AS avgRpm, " +
    "max(rate(count(*), 1 minute)) AS maxRpm, average(duration) AS respMs, percentile(duration, 95) AS p95 " +
    "FROM Transaction FACET transactionName",
  customerRegex: "^\\/+([A-Za-z0-9_.-]+)",
};

const KEY_QUERY = "nrql_traffic_query";
const KEY_REGEX = "nrql_customer_regex";

export async function getNrTrafficConfig(): Promise<NrTrafficConfig> {
  try {
    const rows = await chSelect<{ key: string; value: string }>(
      "SELECT key, anyLast(value) AS value FROM eventscale.app_config WHERE key IN {keys:Array(String)} GROUP BY key",
      { keys: [KEY_QUERY, KEY_REGEX] }
    );
    const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    return {
      query: map[KEY_QUERY] || DEFAULT_NR_TRAFFIC.query,
      customerRegex: map[KEY_REGEX] || DEFAULT_NR_TRAFFIC.customerRegex,
    };
  } catch {
    return { ...DEFAULT_NR_TRAFFIC };
  }
}

export async function saveNrTrafficConfig(cfg: NrTrafficConfig): Promise<void> {
  const pairs: Array<[string, string]> = [
    [KEY_QUERY, cfg.query.trim()],
    [KEY_REGEX, cfg.customerRegex.trim()],
  ];
  for (const [key, value] of pairs) {
    if (!value) continue;
    await chExec("ALTER TABLE eventscale.app_config DELETE WHERE key = {key:String}", { key });
    await chExec("INSERT INTO eventscale.app_config (key, value) VALUES ({key:String}, {value:String})", { key, value });
  }
}

// Build the runnable query for a window: substitute {start}/{end} placeholders
// or append SINCE/UNTIL when the template has none.
export function buildWindowQuery(query: string, startIso: string, endIso: string): string {
  let q = query.trim().replace(/;+\s*$/, "");
  if (/\{start\}/i.test(q) || /\{end\}/i.test(q)) {
    q = q.replace(/\{start\}/gi, startIso).replace(/\{end\}/gi, endIso);
    return q;
  }
  return `${q} SINCE '${startIso}' UNTIL '${endIso}'`;
}

// Extract the customer from a facet value using the configured regex
// (default: first path segment — "netflix/GetEntitlements" → "netflix").
export function extractCustomer(facetValue: string, customerRegex: string): string {
  try {
    const re = new RegExp(customerRegex);
    const m = String(facetValue || "").match(re);
    if (m && m[1]) return m[1].toLowerCase();
  } catch {
    // fall through to default parsing
  }
  const seg = String(facetValue || "").split("/").map((s) => s.trim()).filter(Boolean);
  if (seg.length >= 2) return seg[seg.length - 2].toLowerCase(); // strip trailing action
  if (seg.length === 1) return seg[0].toLowerCase();
  return "";
}

export interface CustomerTraffic {
  customer: string;
  min: number;
  avg: number;
  max: number;
  avgResponseMs: number;
  p95Ms: number;
  endpoints: number;
  source: "newrelic-live";
}

function toNum(v: unknown): number {
  const n = Number(v);
  return isFinite(n) ? n : 0;
}

// Run the configured NRQL over the window and aggregate per customer.
// Values are requests-per-minute (rpm). Multiple facets of the same customer
// are combined: min/max/avg summed across endpoints, weighted avg response by
// avg throughput.
export async function queryCustomerTraffic(
  startMs: number,
  endMs: number
): Promise<{
  ok: boolean;
  customers: CustomerTraffic[];
  error?: string;
  query?: string;
  accountsQueried?: number;
  accountErrors?: string[];
}> {
  const cfg = await getNrTrafficConfig();
  const startIso = new Date(startMs).toISOString().slice(0, 19).replace("T", " ");
  const endIso = new Date(endMs).toISOString().slice(0, 19).replace("T", " ");
  const q = buildWindowQuery(cfg.query, startIso, endIso);

  const accounts = await listAccounts(true);
  const nrAccounts = accounts.filter(
    (a) =>
      a.provider === "newrelic" &&
      a.status !== "demo" &&
      !(a.config as Record<string, unknown>)?.demo &&
      (a.config as Record<string, unknown>)?.apiKey
  );
  if (!nrAccounts.length) {
    return { ok: false, customers: [], error: "New Relic is not linked (Settings → New Relic traffic source)", query: q };
  }

  const byCustomer = new Map<string, { min: number; avg: number; max: number; respW: number; respSum: number; p95: number; endpoints: number }>();
  const accountErrors: string[] = [];
  let accountsQueried = 0;

  // Query every linked New Relic account and combine the per-customer series.
  // Different accounts may cover different customers/apps or regions.
  for (const nr of nrAccounts) {
    try {
      const results = await runNrql(nr.config as NrConfig, q);
      accountsQueried += 1;
      for (const r of results) {
        const facet = Array.isArray(r.facet) ? String(r.facet[0] ?? "") : String(r.facet ?? r.transactionName ?? "");
        const customer = extractCustomer(facet, cfg.customerRegex);
        if (!customer) continue;
        const cur = byCustomer.get(customer) || { min: 0, avg: 0, max: 0, respW: 0, respSum: 0, p95: 0, endpoints: 0 };
        cur.min += toNum(r.minRpm);
        cur.avg += toNum(r.avgRpm);
        cur.max += toNum(r.maxRpm);
        const w = toNum(r.avgRpm);
        cur.respSum += toNum(r.respMs) * w;
        cur.respW += w;
        cur.p95 = Math.max(cur.p95, toNum(r.p95));
        cur.endpoints += 1;
        byCustomer.set(customer, cur);
      }
    } catch (err) {
      accountErrors.push(`${nr.name || nr.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (!accountsQueried) {
    return {
      ok: false,
      customers: [],
      error: accountErrors[0] || "New Relic query failed for all linked accounts",
      query: q,
      accountErrors,
    };
  }

  const customers: CustomerTraffic[] = Array.from(byCustomer.entries())
    .map(([customer, c]) => ({
      customer,
      min: Math.round(c.min), // requests/minute at each aggregate level
      avg: Math.round(c.avg),
      max: Math.round(c.max),
      avgResponseMs: c.respW > 0 ? Math.round(c.respSum / c.respW) : 0,
      p95Ms: Math.round(c.p95),
      endpoints: c.endpoints,
      source: "newrelic-live" as const,
    }))
    .sort((a, b) => b.avg - a.avg);
  return {
    ok: true,
    customers,
    query: q,
    accountsQueried,
    ...(accountErrors.length ? { accountErrors } : {}),
  };
}
