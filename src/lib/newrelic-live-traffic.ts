// Live New Relic traffic query for an event window.
//
// Reads the configured New Relic traffic-source query from app_config, runs it
// against every linked New Relic account over the exact event window, resolves
// each facet (request URI / host / app name) to a canonical customer, and
// returns request counts aggregated by customer + endpoint.
//
// This is used by the read/write split panel when the event window is recent
// enough to exist in New Relic Transaction data. Older windows fall back to the
// hourly ClickHouse ledger (eventscale.newrelic_metrics).

import { chSelect } from "@/lib/clickhouse";
import { listAccounts } from "@/lib/accounts";
import { listCustomerRecords } from "@/lib/customer-assets";
import { runNrql, type NrConfig } from "@/lib/providers/newrelic";

const DEFAULT_COUNT_QUERY =
  "SELECT count(*) FROM Transaction " +
  "WHERE appName NOT LIKE '%load%' AND appName NOT LIKE '%stag%' " +
  "AND appName NOT LIKE '%np%' AND appName NOT LIKE '%ccb%' " +
  "FACET request.uri, request.headers.host, appName";

const DEFAULT_IGNORED_TOKENS = [
  "ra", "ide", "api", "apps", "webobjects", "v1", "v2", "v3",
  "endpoint", "callback", "internal", "service", "services", "test",
];

export interface LiveTrafficRow {
  customer: string;
  endpoint: string;
  requests: number;
}

export interface LiveTrafficResult {
  ok: boolean;
  rows: LiveTrafficRow[];
  totalRequests: number;
  matchedRequests: number;
  error?: string;
  query?: string;
  accountsQueried?: number;
}

interface MergeRule {
  from: string;
  to: string;
}

interface HostMapping {
  pattern: string;
  customer: string;
}

interface LiveTrafficConfig {
  query: string;
  customerRegex: string;
  mergeRules: MergeRule[];
  hostMappings: HostMapping[];
  ignoredTokens: string[];
}

interface ResolutionContext {
  tokenToCustomer: Map<string, string>;
  mergeMap: Map<string, string>;
  hostMappings: HostMapping[];
  ignored: Set<string>;
}

function toNum(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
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

async function loadConfig(): Promise<LiveTrafficConfig> {
  let map: Record<string, string> = {};
  try {
    const keys = [
      "nrql_traffic_query",
      "nrql_customer_regex",
      "nrql_merge_rules",
      "nrql_host_mappings",
      "nrql_ignored_tokens",
    ];
    const rows = await chSelect<{ key: string; value: string }>(
      `SELECT key, anyLast(value) AS value
       FROM eventscale.app_config
       WHERE key IN {keys:Array(String)}
       GROUP BY key`,
      { keys }
    );
    map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  } catch {
    // Fall back to defaults when app_config is unavailable.
  }
  const ignoredParsed = parseJsonArray<string>(map.nrql_ignored_tokens)
    .map((t) => String(t || "").trim().toLowerCase())
    .filter(Boolean);
  return {
    query: map.nrql_traffic_query || "",
    customerRegex: (map.nrql_customer_regex || "").trim(),
    mergeRules: parseJsonArray<MergeRule>(map.nrql_merge_rules),
    hostMappings: parseJsonArray<HostMapping>(map.nrql_host_mappings),
    ignoredTokens: ignoredParsed.length ? ignoredParsed : DEFAULT_IGNORED_TOKENS,
  };
}

function compactToken(value: string): string {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

async function buildResolutionContext(cfg: LiveTrafficConfig): Promise<ResolutionContext> {
  const tokenToCustomer = new Map<string, string>();
  const add = (token: string, canonical: string) => {
    const t = String(token || "").trim().toLowerCase();
    if (t && !tokenToCustomer.has(t)) tokenToCustomer.set(t, canonical);
  };

  try {
    const records = await listCustomerRecords();
    for (const c of records) {
      const name = String(c.name || "").trim();
      if (!name) continue;
      add(name, name);
      add(compactToken(name), name);
      for (const alias of c.aliases || []) {
        add(alias, name);
        add(compactToken(alias), name);
      }
    }
  } catch {
    // Continue with merge rules / host mappings only.
  }

  const mergeMap = new Map<string, string>();
  for (const rule of cfg.mergeRules) {
    if (rule.from && rule.to) mergeMap.set(String(rule.from).trim().toLowerCase(), String(rule.to).trim());
  }

  return {
    tokenToCustomer,
    mergeMap,
    hostMappings: cfg.hostMappings.filter((h) => h.pattern && h.customer),
    ignored: new Set(cfg.ignoredTokens.map((t) => String(t || "").trim().toLowerCase())),
  };
}

function canonicalize(rawToken: string, ctx: ResolutionContext): string | null {
  const token = String(rawToken || "").trim().toLowerCase();
  if (!token) return null;

  const direct = ctx.tokenToCustomer.get(token);
  if (direct) return direct;

  const merged = ctx.mergeMap.get(token);
  if (merged) {
    return ctx.tokenToCustomer.get(merged.toLowerCase()) || merged;
  }

  const versionMatch = token.match(/^([a-z0-9_-]+?)v\d+$/);
  if (versionMatch) {
    const base = versionMatch[1].replace(/[-_.]+$/, "");
    const baseCustomer = ctx.tokenToCustomer.get(base) || ctx.mergeMap.get(base);
    if (baseCustomer) return ctx.tokenToCustomer.get(String(baseCustomer).toLowerCase()) || String(baseCustomer);
  }
  return null;
}

function cleanUri(raw: string): string {
  return String(raw || "").split("?")[0].split("#")[0].trim();
}

function extractEndpoint(uri: string): string {
  const clean = cleanUri(uri);
  const segments = clean.split("/").map((s) => s.trim()).filter(Boolean);
  return segments.length ? segments[segments.length - 1] : clean || "(unknown)";
}

function looksLikeCustomerToken(token: string): boolean {
  return /^[A-Za-z0-9_-]{2,}$/.test(token) && !/^\d+$/.test(token);
}

function resolveFacet(
  facets: { uri: string; host: string; appName: string },
  cfg: LiveTrafficConfig,
  ctx: ResolutionContext
): { customer: string | null; endpoint: string } {
  const uri = cleanUri(facets.uri);
  const endpoint = extractEndpoint(uri);
  const segments = uri.split("/").map((s) => s.trim()).filter(Boolean);

  // Optional admin regex override on the raw URI.
  if (cfg.customerRegex) {
    try {
      const match = String(facets.uri || "").match(new RegExp(cfg.customerRegex));
      if (match && match[1]) {
        const hit = canonicalize(match[1], ctx);
        if (hit) return { customer: hit, endpoint };
      }
    } catch {
      // Invalid regex - fall through to structured resolution.
    }
  }

  // Customer is normally the second-to-last path segment:
  //   /Apps/WebObjects/UMServices.woa/ra/tvnz/getEntitlements -> tvnz
  //   tvnz/getEntitlements -> tvnz
  if (segments.length >= 2) {
    const candidate = segments[segments.length - 2];
    const hit = canonicalize(candidate, ctx);
    if (hit) return { customer: hit, endpoint };

    // Unknown but plausible customer token - keep the traffic rather than drop it.
    if (
      looksLikeCustomerToken(candidate) &&
      !ctx.ignored.has(candidate.toLowerCase()) &&
      !candidate.includes(".")
    ) {
      return { customer: candidate, endpoint };
    }
  }

  // Host fallback: rest-prod-tvnz.evergentpd.com -> tvnz -> Tvnz.
  const hostLower = String(facets.host || "").toLowerCase();
  if (hostLower) {
    for (const mapping of ctx.hostMappings) {
      if (hostLower.includes(mapping.pattern.toLowerCase())) {
        const hit = canonicalize(mapping.customer, ctx);
        return { customer: hit || mapping.customer, endpoint };
      }
    }
    const hostTokens = hostLower.split(/[.\-_]+/).filter(Boolean);
    for (const token of hostTokens) {
      if (ctx.ignored.has(token)) continue;
      const hit = canonicalize(token, ctx);
      if (hit) return { customer: hit, endpoint };
    }
  }

  // appName fallback: sy_prod_ums / prod_nv_ums_dtv -> tvnz / dtv.
  const appLower = String(facets.appName || "").toLowerCase();
  if (appLower) {
    for (const token of appLower.split(/[^a-z0-9]+/).filter(Boolean)) {
      if (ctx.ignored.has(token)) continue;
      const hit = canonicalize(token, ctx);
      if (hit) return { customer: hit, endpoint };
    }
  }

  return { customer: null, endpoint };
}

function buildWindowQuery(rawQuery: string, startIso: string, endIso: string): string {
  let q = String(rawQuery || "").trim().replace(/;+\s*$/, "");
  if (!/^select\s+count\s*\(/i.test(q)) q = DEFAULT_COUNT_QUERY;

  if (/\{start\}/i.test(q) || /\{end\}/i.test(q)) {
    q = q.replace(/\{start\}/gi, startIso).replace(/\{end\}/gi, endIso);
  } else {
    q = `${q} SINCE '${startIso}' UNTIL '${endIso}'`;
  }
  if (!/\blimit\b/i.test(q)) q = `${q} LIMIT MAX`;
  return q;
}

function readFacets(row: Record<string, unknown>): { uri: string; host: string; appName: string } {
  const f = row.facet;
  if (Array.isArray(f)) {
    return {
      uri: String(f[0] ?? row.requestUri ?? row.uri ?? ""),
      host: String(f[1] ?? row.host ?? row.requestHeadersHost ?? ""),
      appName: String(f[2] ?? row.appName ?? ""),
    };
  }
  if (f !== undefined && f !== null) {
    return {
      uri: String(f),
      host: String(row.host ?? row.requestHeadersHost ?? ""),
      appName: String(row.appName ?? ""),
    };
  }
  return {
    uri: String(row.requestUri ?? row.uri ?? row.transactionName ?? row.transaction_name ?? ""),
    host: String(row.host ?? row.requestHeadersHost ?? ""),
    appName: String(row.appName ?? ""),
  };
}

function readCount(row: Record<string, unknown>): number {
  for (const key of ["count", "count_0", "count(*)"]) {
    if (row[key] !== undefined) return toNum(row[key]);
  }
  for (const [key, value] of Object.entries(row)) {
    if (/count/i.test(key)) return toNum(value);
  }
  return 0;
}

const liveCache = new Map<string, { ts: number; result: LiveTrafficResult }>();
const LIVE_CACHE_TTL_MS = 60 * 1000;
const LIVE_CACHE_MAX = 80;

/**
 * Query New Relic live for an event window and return request counts by
 * canonical customer + endpoint.
 */
export async function queryLiveTrafficByCustomerEndpoint(
  startMs: number,
  endMs: number
): Promise<LiveTrafficResult> {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return { ok: false, rows: [], totalRequests: 0, matchedRequests: 0, error: "Invalid window" };
  }
  const cacheKey = `${startMs}|${Math.floor(endMs / 60000)}`;
  const cached = liveCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < LIVE_CACHE_TTL_MS) return cached.result;

  const startIso = new Date(startMs).toISOString().slice(0, 19).replace("T", " ");
  const endIso = new Date(endMs).toISOString().slice(0, 19).replace("T", " ");

  const cfg = await loadConfig();
  const q = buildWindowQuery(cfg.query, startIso, endIso);

  const accounts = await listAccounts(true);
  const nrAccounts = accounts.filter((a) => {
    const c = (a.config || {}) as Record<string, unknown>;
    return (
      a.provider === "newrelic" &&
      a.status !== "demo" &&
      a.status !== "disabled" &&
      !c.demo &&
      !!c.apiKey &&
      !!c.accountId
    );
  });
  if (!nrAccounts.length) {
    const result: LiveTrafficResult = {
      ok: false,
      rows: [],
      totalRequests: 0,
      matchedRequests: 0,
      error: "New Relic is not linked (Settings -> New Relic traffic source)",
      query: q,
    };
    liveCache.set(cacheKey, { ts: Date.now(), result });
    return result;
  }

  const ctx = await buildResolutionContext(cfg);
  const agg = new Map<string, LiveTrafficRow>();
  const accountErrors: string[] = [];
  let accountsQueried = 0;
  let totalRequests = 0;
  let matchedRequests = 0;

  for (const account of nrAccounts) {
    try {
      const results = await runNrql(account.config as NrConfig, q);
      accountsQueried += 1;
      for (const row of results) {
        const count = readCount(row);
        if (count <= 0) continue;
        totalRequests += count;
        const facets = readFacets(row);
        const resolved = resolveFacet(facets, cfg, ctx);
        if (!resolved.customer) continue;
        matchedRequests += count;

        const customerKey = resolved.customer.toLowerCase();
        const endpointKey = resolved.endpoint.toLowerCase();
        const key = `${customerKey}|${endpointKey}`;
        const cur = agg.get(key);
        if (cur) cur.requests += count;
        else agg.set(key, { customer: resolved.customer, endpoint: resolved.endpoint, requests: count });
      }
    } catch (err) {
      accountErrors.push(
        `${account.name || account.id}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  if (!accountsQueried) {
    const result: LiveTrafficResult = {
      ok: false,
      rows: [],
      totalRequests: 0,
      matchedRequests: 0,
      error: accountErrors[0] || "New Relic live query failed for all linked accounts",
      query: q,
      accountsQueried,
    };
    liveCache.set(cacheKey, { ts: Date.now(), result });
    return result;
  }

  const result: LiveTrafficResult = {
    ok: true,
    rows: Array.from(agg.values()).sort((a, b) => b.requests - a.requests),
    totalRequests: Math.round(totalRequests),
    matchedRequests: Math.round(matchedRequests),
    query: q,
    accountsQueried,
    ...(accountErrors.length ? { error: accountErrors[0] } : {}),
  };

  if (liveCache.size >= LIVE_CACHE_MAX) {
    const oldestKey = liveCache.keys().next().value;
    if (oldestKey) liveCache.delete(oldestKey);
  }
  liveCache.set(cacheKey, { ts: Date.now(), result });
  return result;
}
