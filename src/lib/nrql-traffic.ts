// Configurable New Relic traffic ingestion + customer parsing pipeline.
//
// The admin supplies an NRQL that FACETs on request.uri (+ optionally
// request.headers.host and appName), e.g.
//
//   FROM Transaction SELECT count(*) WHERE appName NOT LIKE '%load%' ...
//   FACET request.uri, request.headers.host, appName LIMIT MAX
//
// Each facet row is then resolved to a canonical customer:
//   1. URI parse     — "/Apps/.../ra/sony/jusPayNotification" → candidate "sony"
//                      (second-to-last path segment; endpoint = last segment)
//   2. Whitelist     — candidate must resolve to a known customer (name or
//                      alias) from the Assets-mapping customer table
//   3. Merge rules   — "sonyv2" → "sony" (explicit rules + automatic vN strip)
//   4. Host fallback — "rest-prod-sony.evergent.com" → token "sony" → Sony
//   5. appName       — "prod_nv_ums_dtv" → token "dtv" → DTV
// Anything unresolved (dots, query strings, unknown tokens, deep paths like
// customer/endpoint/xxxx where the candidate is not a real customer) is
// ignored and reported as a diagnostic sample.

import { chSelect, chExec } from "@/lib/clickhouse";
import { listAccounts } from "@/lib/accounts";
import { runNrql, type NrConfig } from "@/lib/providers/newrelic";
import { listCustomerRecords, type CustomerRecord } from "@/lib/customer-assets";

// ---------------------------------------------------------------------------
// Configuration model
// ---------------------------------------------------------------------------

export interface MergeRule {
  from: string;
  to: string;
}

export interface HostMapping {
  pattern: string;
  customer: string;
}

export interface NrTrafficConfig {
  query: string;
  customerRegex: string;
  mergeRules: MergeRule[];
  hostMappings: HostMapping[];
  ignoredTokens: string[];
}

export const DEFAULT_NR_TRAFFIC: NrTrafficConfig = {
  query:
    "SELECT count(*) FROM Transaction WHERE appName NOT LIKE '%load%' AND appName NOT LIKE '%stag%' " +
    "AND appName NOT LIKE '%np%' AND appName NOT LIKE '%ccb%' " +
    "FACET request.uri, request.headers.host, appName",
  customerRegex: "",
  mergeRules: [],
  hostMappings: [],
  ignoredTokens: [
    "ra", "ide", "api", "apps", "webobjects", "v1", "v2", "v3",
    "endpoint", "callback", "internal", "service", "services", "test",
  ],
};

const KEY_QUERY = "nrql_traffic_query";
const KEY_REGEX = "nrql_customer_regex";
const KEY_MERGE = "nrql_merge_rules";
const KEY_HOSTS = "nrql_host_mappings";
const KEY_IGNORED = "nrql_ignored_tokens";

export async function getNrTrafficConfig(): Promise<NrTrafficConfig> {
  try {
    const rows = await chSelect<{ key: string; value: string }>(
      "SELECT key, anyLast(value) AS value FROM eventscale.app_config WHERE key IN {keys:Array(String)} GROUP BY key",
      { keys: [KEY_QUERY, KEY_REGEX, KEY_MERGE, KEY_HOSTS, KEY_IGNORED] }
    );
    const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    return {
      query: map[KEY_QUERY] || DEFAULT_NR_TRAFFIC.query,
      customerRegex: map[KEY_REGEX] || DEFAULT_NR_TRAFFIC.customerRegex,
      mergeRules: parseJsonArray<MergeRule>(map[KEY_MERGE]),
      hostMappings: parseJsonArray<HostMapping>(map[KEY_HOSTS]),
      ignoredTokens: parseJsonArray<string>(map[KEY_IGNORED]).length
        ? parseJsonArray<string>(map[KEY_IGNORED])
        : DEFAULT_NR_TRAFFIC.ignoredTokens,
    };
  } catch {
    return { ...DEFAULT_NR_TRAFFIC };
  }
}

function parseJsonArray<T>(raw: string | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

export async function saveNrTrafficConfig(cfg: NrTrafficConfig): Promise<void> {
  const pairs: Array<[string, string]> = [
    [KEY_QUERY, cfg.query.trim()],
    [KEY_REGEX, (cfg.customerRegex || "").trim()],
    [KEY_MERGE, JSON.stringify(cfg.mergeRules || [])],
    [KEY_HOSTS, JSON.stringify(cfg.hostMappings || [])],
    [KEY_IGNORED, JSON.stringify(cfg.ignoredTokens || [])],
  ];
  for (const [key, value] of pairs) {
    await chExec("ALTER TABLE eventscale.app_config DELETE WHERE key = {key:String}", { key });
    await chExec("INSERT INTO eventscale.app_config (key, value) VALUES ({key:String}, {value:String})", { key, value });
  }
}

// ---------------------------------------------------------------------------
// Customer token index (whitelist built from Assets-mapping customers)
// ---------------------------------------------------------------------------

export interface CustomerTokenIndex {
  tokenToCustomer: Map<string, string>; // lowercase token -> canonical customer name
  customers: CustomerRecord[];
}

export async function buildCustomerTokenIndex(): Promise<CustomerTokenIndex> {
  const customers = await listCustomerRecords();
  const tokenToCustomer = new Map<string, string>();
  const add = (token: string, canonical: string) => {
    const t = token.toLowerCase().trim();
    if (!t) return;
    if (!tokenToCustomer.has(t)) tokenToCustomer.set(t, canonical);
  };
  for (const c of customers) {
    add(c.name, c.name);
    // compact form: "GLOBAL NV" → "globalnv"
    add(c.name.replace(/[^a-z0-9]/gi, ""), c.name);
    for (const a of c.aliases || []) {
      add(a, c.name);
      add(a.replace(/[^a-z0-9]/gi, ""), c.name);
    }
  }
  return { tokenToCustomer, customers };
}

// ---------------------------------------------------------------------------
// URI / host parsing
// ---------------------------------------------------------------------------

export function cleanUri(raw: string): string {
  return String(raw || "")
    .split("?")[0]
    .split("#")[0]
    .trim();
}

export interface UriCandidate {
  customerToken: string;
  endpoint: string;
}

// Extract the customer/endpoint pair from a request URI. The customer is the
// second-to-last path segment and the endpoint the last one:
//   "Netflix/GetEntitlements"                        → netflix / GetEntitlements
//   "/Apps/WebObjects/UMS.woa/ra/sony/jusPay"        → sony / jusPay
//   "/x/customer/endpoint/xxxx" (candidate invalid)  → rejected by caller
// Rejects: query strings already stripped; candidates containing dots
// ("UMServices.woa"), digits-only tokens, or tokens in the ignore list.
export function extractUriCandidate(
  rawUri: string,
  ignoredTokens: Set<string>
): { ok: true; candidate: UriCandidate } | { ok: false; reason: string } {
  const uri = cleanUri(rawUri);
  if (!uri) return { ok: false, reason: "empty-uri" };
  const segs = uri.split("/").map((s) => s.trim()).filter(Boolean);
  if (segs.length < 2) return { ok: false, reason: "too-few-segments" };

  const endpoint = segs[segs.length - 1];
  const customerToken = segs[segs.length - 2];

  if (endpoint.includes(".") || endpoint.includes("?")) {
    return { ok: false, reason: "endpoint-contains-dot" };
  }
  if (customerToken.includes(".") || customerToken.includes("?")) {
    return { ok: false, reason: "customer-contains-dot" };
  }
  if (!/^[A-Za-z0-9_-]+$/.test(customerToken)) {
    return { ok: false, reason: "customer-not-alphanumeric" };
  }
  if (customerToken.length < 2 || /^\d+$/.test(customerToken)) {
    return { ok: false, reason: "customer-too-short-or-numeric" };
  }
  if (ignoredTokens.has(customerToken.toLowerCase())) {
    return { ok: false, reason: "customer-in-ignore-list:" + customerToken.toLowerCase() };
  }
  return { ok: true, candidate: { customerToken, endpoint } };
}

// Split a hostname into candidate tokens: "rest-prod-sony.evergent.com" →
// ["rest","prod","sony","evergent","com"].
export function hostTokens(host: string): string[] {
  return String(host || "")
    .toLowerCase()
    .split(/[.\-_]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// Resolution pipeline
// ---------------------------------------------------------------------------

export interface ResolutionContext {
  index: CustomerTokenIndex;
  cfg: NrTrafficConfig;
  mergeMap: Map<string, string>; // lowercase from -> canonical to
  hostMap: Array<{ pattern: string; customer: string }>;
  ignored: Set<string>;
}

export async function buildResolutionContext(
  cfg: NrTrafficConfig,
  index?: CustomerTokenIndex
): Promise<ResolutionContext> {
  const idx = index || (await buildCustomerTokenIndex());
  const mergeMap = new Map<string, string>();
  for (const rule of cfg.mergeRules || []) {
    if (rule.from && rule.to) mergeMap.set(rule.from.toLowerCase().trim(), rule.to.trim());
  }
  return {
    index: idx,
    cfg,
    mergeMap,
    hostMap: (cfg.hostMappings || []).filter((h) => h.pattern && h.customer),
    ignored: new Set((cfg.ignoredTokens || []).map((t) => t.toLowerCase().trim())),
  };
}

export type ResolveVia = "uri-alias" | "uri-merge" | "uri-version" | "host-config" | "host-token" | "app-token" | "regex";

export interface Resolution {
  customer: string | null; // canonical customer name, null = ignored
  via: ResolveVia | null;
  reason?: string; // ignore reason when customer is null
}

function canonicalize(token: string, ctx: ResolutionContext): { customer: string; via: ResolveVia } | null {
  const t = token.toLowerCase().trim();
  if (!t) return null;

  // 1. exact whitelist (name or alias)
  const direct = ctx.index.tokenToCustomer.get(t);
  if (direct) return { customer: direct, via: "uri-alias" };

  // 2. explicit merge rules (sonyv2 → sony)
  const merged = ctx.mergeMap.get(t);
  if (merged) {
    const canonical = ctx.index.tokenToCustomer.get(merged.toLowerCase().trim()) || merged;
    return { customer: canonical, via: "uri-merge" };
  }

  // 3. automatic version strip: "sonyv2" / "astro-v3" → base token
  const versionMatch = t.match(/^([a-z0-9_-]+?)v\d+$/);
  if (versionMatch) {
    const base = versionMatch[1].replace(/[-_.]+$/, "");
    const baseCustomer = ctx.index.tokenToCustomer.get(base) || ctx.mergeMap.get(base);
    if (baseCustomer) {
      const canonical = ctx.index.tokenToCustomer.get(String(baseCustomer).toLowerCase()) || String(baseCustomer);
      return { customer: canonical, via: "uri-version" };
    }
  }

  return null;
}

export function resolveCustomer(
  rawUri: string,
  host: string,
  appName: string,
  ctx: ResolutionContext,
  customRegex?: string
): Resolution {
  // 0. optional custom regex override on the raw URI
  if (customRegex) {
    try {
      const m = String(rawUri || "").match(new RegExp(customRegex));
      if (m && m[1]) {
        const hit = canonicalize(m[1], ctx);
        if (hit) return { customer: hit.customer, via: "regex" };
      }
    } catch {
      // invalid regex — fall through to the structured pipeline
    }
  }

  // 1-3. structured URI parse + whitelist/merge/version resolution
  const parsed = extractUriCandidate(rawUri, ctx.ignored);
  if (parsed.ok) {
    const hit = canonicalize(parsed.candidate.customerToken, ctx);
    if (hit) return { customer: hit.customer, via: hit.via };
  }

  // 4. host: configured substring mappings first, then token whitelist match
  const hostLower = String(host || "").toLowerCase();
  if (hostLower) {
    for (const h of ctx.hostMap) {
      if (hostLower.includes(h.pattern.toLowerCase())) {
        const canonical = ctx.index.tokenToCustomer.get(h.customer.toLowerCase().trim()) || h.customer;
        return { customer: canonical, via: "host-config" };
      }
    }
    for (const tok of hostTokens(host)) {
      if (ctx.ignored.has(tok)) continue;
      const hit = ctx.index.tokenToCustomer.get(tok);
      if (hit) return { customer: hit, via: "host-token" };
    }
  }

  // 5. appName tokens: "prod_nv_ums_dtv" → "dtv"
  const appLower = String(appName || "").toLowerCase();
  if (appLower) {
    for (const tok of appLower.split(/[^a-z0-9]+/)) {
      if (!tok || ctx.ignored.has(tok)) continue;
      const hit = ctx.index.tokenToCustomer.get(tok);
      if (hit) return { customer: hit, via: "app-token" };
    }
  }

  return {
    customer: null,
    via: null,
    reason: parsed.ok ? "unknown-customer:" + parsed.candidate.customerToken : parsed.reason,
  };
}

// ---------------------------------------------------------------------------
// NRQL execution + aggregation
// ---------------------------------------------------------------------------

export interface CustomerTraffic {
  customer: string;
  min: number;
  avg: number;
  max: number;
  avgResponseMs: number;
  p95Ms: number;
  endpoints: number;
  requests: number; // raw request count in the window
  via: Record<string, number>; // how rows were attributed, e.g. { "uri-alias": 12, "host-token": 3 }
  source: "newrelic-live";
}

export interface UnmatchedSample {
  uri: string;
  host: string;
  appName: string;
  reason: string;
  count: number;
}

export interface TrafficProbeResult {
  ok: boolean;
  error?: string;
  query?: string;
  customers: CustomerTraffic[];
  unmatched: UnmatchedSample[];
  totalRequests: number;
  matchedRequests: number;
}

function toNum(v: unknown): number {
  const n = Number(v);
  return isFinite(n) ? n : 0;
}

export function buildWindowQuery(query: string, startIso: string, endIso: string): string {
  let q = query.trim().replace(/;+\s*$/, "");
  if (/\{start\}/i.test(q) || /\{end\}/i.test(q)) {
    return q.replace(/\{start\}/gi, startIso).replace(/\{end\}/gi, endIso);
  }
  return `${q} SINCE '${startIso}' UNTIL '${endIso}'`;
}

// Extract uri / host / appName from a facet row. Supports both the multi-facet
// array form (facet: [uri, host, appName]) and named fields.
function readFacets(r: Record<string, unknown>): { uri: string; host: string; appName: string } {
  const f = r.facet;
  if (Array.isArray(f)) {
    return {
      uri: String(f[0] ?? ""),
      host: String(f[1] ?? ""),
      appName: String(f[2] ?? r.appName ?? ""),
    };
  }
  return {
    uri: String(f ?? r.requestUri ?? r.uri ?? ""),
    host: String(r.host ?? r.requestHeadersHost ?? ""),
    appName: String(r.appName ?? ""),
  };
}

// Run the configured NRQL over the window, resolve every row to a customer and
// aggregate per-customer rpm. Unresolved rows are collected as diagnostics.
export async function queryCustomerTraffic(
  startMs: number,
  endMs: number,
  options?: { includeDiagnostics?: boolean }
): Promise<TrafficProbeResult & { windowMinutes?: number }> {
  const cfg = await getNrTrafficConfig();
  const startIso = new Date(startMs).toISOString().slice(0, 19).replace("T", " ");
  const endIso = new Date(endMs).toISOString().slice(0, 19).replace("T", " ");
  const q = buildWindowQuery(cfg.query, startIso, endIso);
  const windowMinutes = Math.max(1, (endMs - startMs) / 60000);

  const accounts = await listAccounts(true);
  const nr = accounts.find(
    (a) =>
      a.provider === "newrelic" &&
      a.status !== "demo" &&
      !(a.config as Record<string, unknown>)?.demo &&
      (a.config as Record<string, unknown>)?.apiKey
  );
  if (!nr) {
    return {
      ok: false,
      customers: [],
      unmatched: [],
      totalRequests: 0,
      matchedRequests: 0,
      error: "New Relic is not linked (Settings → New Relic traffic source)",
      query: q,
    };
  }

  const ctx = await buildResolutionContext(cfg);

  try {
    const results = await runNrql(nr.config as NrConfig, q);
    const byCustomer = new Map<
      string,
      { min: number; avg: number; max: number; respW: number; respSum: number; p95: number; endpoints: number; requests: number; via: Record<string, number> }
    >();
    const unmatchedMap = new Map<string, UnmatchedSample>();
    let totalRequests = 0;
    let matchedRequests = 0;

    for (const r of results) {
      const { uri, host, appName } = readFacets(r);
      const resolution = resolveCustomer(uri, host, appName, ctx, cfg.customerRegex || undefined);

      // Throughput: prefer explicit rpm aliases; fall back to raw count
      // normalized to requests/minute over the window.
      const hasRpm = r.minRpm !== undefined || r.avgRpm !== undefined || r.maxRpm !== undefined;
      const rawCount = toNum(r.count);
      const minRpm = hasRpm ? toNum(r.minRpm) : rawCount / windowMinutes;
      const avgRpm = hasRpm ? toNum(r.avgRpm) : rawCount / windowMinutes;
      const maxRpm = hasRpm ? toNum(r.maxRpm) : rawCount / windowMinutes;
      const requests = hasRpm ? Math.round(avgRpm * windowMinutes) : rawCount;

      totalRequests += requests;

      if (!resolution.customer) {
        if (options?.includeDiagnostics && uri) {
          const key = `${uri}|${host}|${appName}`;
          const prev = unmatchedMap.get(key);
          if (prev) prev.count += requests;
          else
            unmatchedMap.set(key, {
              uri: cleanUri(uri) || "(empty)",
              host,
              appName,
              reason: resolution.reason || "unresolved",
              count: requests,
            });
        }
        continue;
      }

      matchedRequests += requests;
      const cur =
        byCustomer.get(resolution.customer) ||
        { min: 0, avg: 0, max: 0, respW: 0, respSum: 0, p95: 0, endpoints: 0, requests: 0, via: {} };
      cur.min += minRpm;
      cur.avg += avgRpm;
      cur.max += maxRpm;
      const w = avgRpm;
      cur.respSum += toNum(r.respMs) * w;
      cur.respW += w;
      cur.p95 = Math.max(cur.p95, toNum(r.p95));
      cur.endpoints += 1;
      cur.requests += requests;
      cur.via[resolution.via || "unknown"] = (cur.via[resolution.via || "unknown"] || 0) + 1;
      byCustomer.set(resolution.customer, cur);
    }

    const customers: CustomerTraffic[] = Array.from(byCustomer.entries())
      .map(([customer, c]) => ({
        customer,
        min: Math.round(c.min),
        avg: Math.round(c.avg),
        max: Math.round(c.max),
        avgResponseMs: c.respW > 0 ? Math.round(c.respSum / c.respW) : 0,
        p95Ms: Math.round(c.p95),
        endpoints: c.endpoints,
        requests: c.requests,
        via: c.via,
        source: "newrelic-live" as const,
      }))
      .sort((a, b) => b.avg - a.avg);

    const unmatched = Array.from(unmatchedMap.values()).sort((a, b) => b.count - a.count);

    return {
      ok: true,
      customers,
      unmatched,
      totalRequests,
      matchedRequests,
      query: q,
      windowMinutes,
    };
  } catch (err) {
    return {
      ok: false,
      customers: [],
      unmatched: [],
      totalRequests: 0,
      matchedRequests: 0,
      error: String(err),
      query: q,
    };
  }
}

// ---------------------------------------------------------------------------
// Auto-sync: fire-and-forget background refresh used by dashboards so the API
// Traffic chart and Unit Economics populate without manual action. Guarded by
// an in-memory lock + staleness check so concurrent page loads don't stampede.
// ---------------------------------------------------------------------------

const syncLock: { running: boolean; lastAttempt: number } = { running: false, lastAttempt: 0 };
const SYNC_MIN_INTERVAL_MS = 10 * 60 * 1000; // at most one auto-sync per 10 min

export function isTrafficStale(): boolean {
  return syncLock.lastAttempt === 0;
}

export async function maybeAutoSyncTraffic(maxHours = 168): Promise<void> {
  if (syncLock.running) return;
  if (Date.now() - syncLock.lastAttempt < SYNC_MIN_INTERVAL_MS) return;
  syncLock.running = true;
  syncLock.lastAttempt = Date.now();
  try {
    const { chSelect } = await import("@/lib/clickhouse");
    const rows = await chSelect<{ c: string; newest: string }>(
      "SELECT count() AS c, dateDiff('minute', max(timestamp), now()) AS newest FROM eventscale.newrelic_metrics"
    );
    const rowCount = Number(rows[0]?.c) || 0;
    const minutesBehind = Number(rows[0]?.newest);
    const stale = rowCount === 0 || (Number.isFinite(minutesBehind) && minutesBehind > 120);
    if (!stale) return;
    console.log("[nrql-traffic] ledger empty/stale — auto-syncing traffic from New Relic…");
    const result = await syncTrafficToClickhouse(maxHours);
    console.log(
      `[nrql-traffic] auto-sync ${result.ok ? "done" : "failed"}: ${result.rowsWritten} rows, ${result.customersWritten} customers` +
        (result.error ? ` (${result.error.slice(0, 160)})` : "")
    );
  } catch (err) {
    console.error("[nrql-traffic] auto-sync failed:", err);
  } finally {
    syncLock.running = false;
  }
}

// ---------------------------------------------------------------------------
// ClickHouse ingestion: sync parsed New Relic traffic into newrelic_metrics
// ---------------------------------------------------------------------------

export interface TrafficSyncResult {
  ok: boolean;
  error?: string;
  rowsWritten: number;
  customersWritten: number;
  ignoredRows: number;
  windowHours: number;
  oldestTimestamp?: string;
  newestTimestamp?: string;
}

interface TimeSeriesPoint {
  beginTime?: string;
  endTime?: string;
  [key: string]: unknown;
}

// Pull the raw per-URI time series from New Relic and persist one
// newrelic_metrics row per (hour, customer). Uses TIMESERIES 1 hour so a whole
// window (e.g. 7 days = 168 hourly buckets) arrives in a single NRQL call.
// Handles both result shapes: flat rows and facet+timeSeries arrays.
export async function syncTrafficToClickhouse(hours = 168): Promise<TrafficSyncResult> {
  const { chInsertRows, chSelect } = await import("@/lib/clickhouse");
  const cfg = await getNrTrafficConfig();
  const endMs = Date.now();
  const startMs = endMs - Math.max(1, Math.min(720, hours)) * 3600000;
  const startIso = new Date(startMs).toISOString().slice(0, 19).replace("T", " ");
  const endIso = new Date(endMs).toISOString().slice(0, 19).replace("T", " ");
  const q = buildWindowQuery(cfg.query, startIso, endIso) + " TIMESERIES 1 hour";

  const accounts = await listAccounts(true);
  const nr = accounts.find(
    (a) =>
      a.provider === "newrelic" &&
      a.status !== "demo" &&
      !(a.config as Record<string, unknown>)?.demo &&
      (a.config as Record<string, unknown>)?.apiKey
  );
  if (!nr) {
    return { ok: false, error: "New Relic is not linked (Settings → New Relic traffic source)", rowsWritten: 0, customersWritten: 0, ignoredRows: 0, windowHours: hours };
  }

  const ctx = await buildResolutionContext(cfg);

  try {
    const results = await runNrql(nr.config as NrConfig, q);
    type MetricRow = {
      timestamp: string;
      entity_name: string;
      customer_name: string;
      transaction_name: string;
      region: string;
      api_type: "read" | "write";
      calls_per_minute: number;
      avg_duration_ms: number;
      error_count: number;
    };
    const batch: MetricRow[] = [];
    let ignoredRows = 0;
    let oldest = "";
    let newest = "";

    for (const r of results) {
      const { uri, host, appName } = readFacets(r);
      const resolution = resolveCustomer(uri, host, appName, ctx, cfg.customerRegex || undefined);
      if (!resolution.customer) {
        ignoredRows += 1;
        continue;
      }

      const endpoint = cleanUri(uri).split("/").filter(Boolean).pop() || "(root)";
      // read vs write heuristic on the endpoint verb
      const isWrite = /post|put|patch|delete|create|add|update|refresh|pay|adjust|import|sync/i.test(endpoint);

      // Shape A: facet + timeSeries array (some NerdGraph response forms)
      const ts = r.timeSeries as TimeSeriesPoint[] | undefined;
      if (Array.isArray(ts)) {
        for (const point of ts) {
          const count = toNum(point.count);
          if (count <= 0) continue;
          const begin = String(point.beginTime || point.endTime || "");
          if (!begin) continue;
          const tsCh = new Date(begin.includes("T") ? begin : begin.replace(" ", "T") + "Z")
            .toISOString().slice(0, 19).replace("T", " ");
          if (!oldest || tsCh < oldest) oldest = tsCh;
          if (!newest || tsCh > newest) newest = tsCh;
          batch.push({
            timestamp: tsCh,
            entity_name: appName || host || "newrelic",
            customer_name: resolution.customer,
            transaction_name: endpoint,
            region: hostTokens(host).find((t) => /^(us|eu|ap|sa|me|ca)-/.test(t)) || "unknown",
            api_type: isWrite ? "write" : "read",
            calls_per_minute: count / 60, // hourly count → per-minute rate
            avg_duration_ms: toNum(point.avgDurationMs ?? point.respMs ?? point.duration),
            error_count: Math.round(toNum(point.errorCount)),
          });
        }
        continue;
      }

      // Shape B: flat row. With TIMESERIES, NerdGraph returns one flat row per
      // (facet, hour bucket) carrying beginTimeSeconds / endTimeSeconds epoch
      // values — use them as the bucket timestamp.
      const count = toNum(r.count);
      if (count <= 0) continue;

      let tsCh: string;
      const beginSec = toNum(r.beginTimeSeconds);
      if (beginSec > 0) {
        tsCh = new Date(beginSec * 1000).toISOString().slice(0, 19).replace("T", " ");
      } else {
        const beginRaw = String(r.beginTime ?? "");
        tsCh = beginRaw
          ? new Date(beginRaw.includes("T") ? beginRaw : beginRaw.replace(" ", "T") + "Z").toISOString().slice(0, 19).replace("T", " ")
          : startIso;
      }
      if (!oldest || tsCh < oldest) oldest = tsCh;
      if (!newest || tsCh > newest) newest = tsCh;
      batch.push({
        timestamp: tsCh,
        entity_name: appName || host || "newrelic",
        customer_name: resolution.customer,
        transaction_name: endpoint,
        region: hostTokens(host).find((t) => /^(us|eu|ap|sa|me|ca)-/.test(t)) || "unknown",
        api_type: isWrite ? "write" : "read",
        calls_per_minute: count / 60, // hourly bucket → per-minute rate
        avg_duration_ms: toNum(r.respMs ?? r.avgDurationMs ?? r.duration),
        error_count: Math.round(toNum(r.errorCount)),
      });
    }

    if (!batch.length) {
      return { ok: true, rowsWritten: 0, customersWritten: 0, ignoredRows, windowHours: hours, error: undefined };
    }

    // Idempotent sync: replace this window's rows before inserting.
    await chExec(`ALTER TABLE eventscale.newrelic_metrics DELETE WHERE timestamp >= {start:String} AND timestamp <= {end:String}`, {
      start: startIso,
      end: endIso,
    });

    const chunk = 5000;
    for (let i = 0; i < batch.length; i += chunk) {
      await chInsertRows("eventscale.newrelic_metrics", batch.slice(i, i + chunk));
    }

    const distinct = await chSelect<{ c: string }>(
      "SELECT uniqExact(customer_name) AS c FROM eventscale.newrelic_metrics"
    );

    console.log(
      `[nrql-traffic] synced ${batch.length} rows (${distinct[0]?.c || 0} customers, ${ignoredRows} ignored) for the last ${hours}h`
    );

    return {
      ok: true,
      rowsWritten: batch.length,
      customersWritten: Number(distinct[0]?.c) || 0,
      ignoredRows,
      windowHours: hours,
      oldestTimestamp: oldest,
      newestTimestamp: newest,
    };
  } catch (err) {
    return {
      ok: false,
      error: String(err),
      rowsWritten: 0,
      customersWritten: 0,
      ignoredRows: 0,
      windowHours: hours,
    };
  }
}
