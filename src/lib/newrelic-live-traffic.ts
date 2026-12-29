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
import { listNrAccounts, runNrql, type NrConfig } from "@/lib/providers/newrelic";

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

interface LiveCredential {
  providerId: string;
  name: string;
  apiKey: string;
  accountId: string;
  region: "us" | "eu";
}

interface LiveAccount {
  accountId: string;
  name: string;
  apiKey: string;
  region: "us" | "eu";
  providerId: string;
  isLinkedDefault: boolean;
}

const discoveryCache = new Map<string, { ts: number; accounts: Array<{ id: string; name: string }> }>();
const DISCOVERY_TTL_MS = 5 * 60 * 1000;

async function listActorAccounts(cred: LiveCredential): Promise<Array<{ id: string; name: string }>> {
  const cacheKey = `${cred.region}|${cred.apiKey}|${cred.accountId}`;
  const cached = discoveryCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < DISCOVERY_TTL_MS) return cached.accounts;

  let accounts: Array<{ id: string; name: string }> = [];
  try {
    const cfg: NrConfig = { apiKey: cred.apiKey, accountId: cred.accountId, region: cred.region };
    accounts = await listNrAccounts(cfg);
  } catch {
    // Fall back to the linked account id alone.
  }
  if (!accounts.length) {
    accounts = [{ id: cred.accountId, name: cred.name || `New Relic ${cred.accountId}` }];
  }
  discoveryCache.set(cacheKey, { ts: Date.now(), accounts });
  return accounts;
}

async function loadCustomerAccountMap(): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  try {
    const rows = await chSelect<{ value: string }>(
      `SELECT anyLast(value) AS value
       FROM eventscale.app_config
       WHERE key = 'nrql_customer_accounts'`
    );
    const raw = String(rows[0]?.value || "").trim();
    if (!raw) return map;
    const parsed = JSON.parse(raw);
    const add = (customerRaw: unknown, idsRaw: unknown) => {
      const customer = String(customerRaw || "").trim().toLowerCase();
      if (!customer) return;
      const ids = (Array.isArray(idsRaw) ? idsRaw : [idsRaw])
        .map((id) => String(id ?? "").trim())
        .filter(Boolean);
      if (!ids.length) return;
      const current = map.get(customer) || [];
      for (const id of ids) if (!current.includes(id)) current.push(id);
      map.set(customer, current);
    };
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (item && typeof item === "object") {
          const row = item as Record<string, unknown>;
          add(row.customer, row.accountId ?? row.accountIds ?? row.accounts);
        }
      }
    } else if (parsed && typeof parsed === "object") {
      for (const [customer, ids] of Object.entries(parsed as Record<string, unknown>)) {
        add(customer, ids);
      }
    }
  } catch {
    // Optional override map; automatic matching is used when absent.
  }
  return map;
}

function normalizedTokens(value: string): string[] {
  const lower = String(value || "").trim().toLowerCase();
  if (!lower) return [];
  const compact = lower.replace(/[^a-z0-9]/g, "");
  const parts = lower.split(/[^a-z0-9]+/).filter((t) => t.length >= 2);
  return Array.from(new Set([lower, compact, ...parts].filter(Boolean)));
}

async function customerMatchTokens(customer: string): Promise<Set<string>> {
  const tokens = new Set(normalizedTokens(customer));
  try {
    const records = await listCustomerRecords();
    const lower = customer.trim().toLowerCase();
    const compact = lower.replace(/[^a-z0-9]/g, "");
    for (const rec of records) {
      const nameLower = String(rec.name || "").trim().toLowerCase();
      const nameCompact = nameLower.replace(/[^a-z0-9]/g, "");
      const aliasKeys = (rec.aliases || []).map((a) => String(a || "").trim().toLowerCase());
      const matches =
        nameLower === lower ||
        nameCompact === compact ||
        aliasKeys.some((a) => a === lower || a.replace(/[^a-z0-9]/g, "") === compact);
      if (!matches) continue;
      for (const value of [rec.name, ...(rec.aliases || [])]) {
        for (const token of normalizedTokens(value)) tokens.add(token);
      }
    }
  } catch {
    // Match on the raw customer name alone.
  }
  return tokens;
}

function accountMatchesCustomer(accountName: string, tokens: Set<string>): boolean {
  const lower = String(accountName || "").trim().toLowerCase();
  if (!lower) return false;
  const compact = lower.replace(/[^a-z0-9]/g, "");
  if (tokens.has(lower) || (compact && tokens.has(compact))) return true;
  const parts = lower.split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
  return parts.some((t) => tokens.has(t));
}

function isNoiseAccountName(name: string): boolean {
  return /storage account/i.test(String(name || ""));
}

async function loadLiveCredentials(): Promise<LiveCredential[]> {
  const providerAccounts = await listAccounts(true);
  const credentials: LiveCredential[] = [];
  for (const acc of providerAccounts) {
    const cfg = (acc.config || {}) as Record<string, unknown>;
    if (
      acc.provider !== "newrelic" ||
      acc.status === "demo" ||
      acc.status === "disabled" ||
      cfg.demo ||
      !cfg.apiKey ||
      !cfg.accountId
    ) continue;
    credentials.push({
      providerId: acc.id,
      name: acc.name,
      apiKey: String(cfg.apiKey),
      accountId: String(cfg.accountId),
      region: String(cfg.region || "us").toLowerCase() === "eu" ? "eu" : "us",
    });
  }
  return credentials;
}

async function discoverLiveAccounts(credentials: LiveCredential[]): Promise<{
  allAccounts: LiveAccount[];
  linkedAccounts: LiveAccount[];
}> {
  const discovered = new Map<string, LiveAccount>();
  await Promise.all(
    credentials.map(async (cred) => {
      const actorAccounts = await listActorAccounts(cred);
      for (const actor of actorAccounts) {
        const id = String(actor.id);
        const key = `${cred.region}|${id}`;
        const existing = discovered.get(key);
        if (!existing) {
          discovered.set(key, {
            accountId: id,
            name: String(actor.name || cred.name || `New Relic ${id}`),
            apiKey: cred.apiKey,
            region: cred.region,
            providerId: cred.providerId,
            isLinkedDefault: id === cred.accountId,
          });
        } else if (id === cred.accountId) {
          existing.isLinkedDefault = true;
        }
      }
    })
  );
  const allAccounts = Array.from(discovered.values());
  const linkKeys = new Set(credentials.map((c) => `${c.region}|${c.accountId}`));
  const linkedAccounts = allAccounts.filter((a) => linkKeys.has(`${a.region}|${a.accountId}`));
  return { allAccounts, linkedAccounts };
}

async function resolveLiveAccounts(customer?: string): Promise<{
  accounts: LiveAccount[];
  fallbackAccounts: LiveAccount[];
}> {
  const credentials = await loadLiveCredentials();
  if (!credentials.length) return { accounts: [], fallbackAccounts: [] };
  const { allAccounts, linkedAccounts } = await discoverLiveAccounts(credentials);

  if (!customer || !customer.trim()) {
    return {
      accounts: allAccounts.filter((a) => !isNoiseAccountName(a.name)),
      fallbackAccounts: linkedAccounts,
    };
  }

  const normalized = customer.trim().toLowerCase();
  const compact = normalized.replace(/[^a-z0-9]/g, "");
  const mapping = await loadCustomerAccountMap();
  let mappedIds = mapping.get(normalized) || [];
  if (!mappedIds.length) {
    for (const [key, value] of mapping.entries()) {
      if (key.replace(/[^a-z0-9]/g, "") === compact) {
        mappedIds = value;
        break;
      }
    }
  }
  if (mappedIds.length) {
    const matched = allAccounts.filter(
      (a) => mappedIds.includes(a.accountId) || mappedIds.includes(`${a.region}:${a.accountId}`)
    );
    if (matched.length) return { accounts: matched, fallbackAccounts: linkedAccounts };
    const first = credentials[0];
    return {
      accounts: mappedIds.map((rawId) => {
        const [maybeRegion, maybeId] = rawId.includes(":") ? rawId.split(":") : ["", rawId];
        const region = (maybeRegion === "eu" ? "eu" : first.region) as "us" | "eu";
        return {
          accountId: maybeId || rawId,
          name: `New Relic ${maybeId || rawId}`,
          apiKey: first.apiKey,
          region,
          providerId: first.providerId,
          isLinkedDefault: false,
        };
      }),
      fallbackAccounts: linkedAccounts,
    };
  }

  const tokens = await customerMatchTokens(customer);
  const matchedByName = allAccounts.filter(
    (a) => !isNoiseAccountName(a.name) && accountMatchesCustomer(a.name, tokens)
  );
  if (matchedByName.length) {
    return { accounts: matchedByName, fallbackAccounts: linkedAccounts };
  }
  return {
    accounts: linkedAccounts.length ? linkedAccounts : allAccounts.filter((a) => !isNoiseAccountName(a.name)),
    fallbackAccounts: linkedAccounts,
  };
}

export interface DiscoveredNewRelicAccount {
  accountId: string;
  name: string;
  region: string;
  isLinkedDefault: boolean;
  linkSource: "explicit" | "name-match" | "default" | "none";
  linkedCustomers: string[];
}

/** Discovered sub-accounts + customer routing for the Settings UI. */
export async function getNewRelicDiscoveredAccounts(): Promise<{
  subAccounts: DiscoveredNewRelicAccount[];
  explicitMappings: Record<string, string[]>;
}> {
  const credentials = await loadLiveCredentials();
  if (!credentials.length) return { subAccounts: [], explicitMappings: {} };
  const { allAccounts, linkedAccounts } = await discoverLiveAccounts(credentials);
  const mapping = await loadCustomerAccountMap();
  const records = await listCustomerRecords();

  const displayByKey = new Map<string, string>();
  for (const rec of records) {
    const name = String(rec.name || "").trim();
    if (!name) continue;
    displayByKey.set(name.toLowerCase(), name);
    displayByKey.set(name.toLowerCase().replace(/[^a-z0-9]/g, ""), name);
    for (const alias of rec.aliases || []) {
      const a = String(alias || "").trim().toLowerCase();
      if (!a) continue;
      if (!displayByKey.has(a)) displayByKey.set(a, name);
      const compact = a.replace(/[^a-z0-9]/g, "");
      if (compact && !displayByKey.has(compact)) displayByKey.set(compact, name);
    }
  }

  const explicitMappings: Record<string, string[]> = {};
  for (const [customer, ids] of mapping.entries()) explicitMappings[customer] = ids;

  const linkedKeys = new Set(linkedAccounts.map((a) => `${a.region}|${a.accountId}`));
  const subAccounts: DiscoveredNewRelicAccount[] = [];
  for (const acc of allAccounts) {
    if (isNoiseAccountName(acc.name)) continue;
    const isLinked = linkedKeys.has(`${acc.region}|${acc.accountId}`) || acc.isLinkedDefault;

    const explicitCustomers: string[] = [];
    for (const [customer, ids] of mapping.entries()) {
      if (ids.includes(acc.accountId) || ids.includes(`${acc.region}:${acc.accountId}`)) {
        const display =
          displayByKey.get(customer) ||
          displayByKey.get(customer.replace(/[^a-z0-9]/g, "")) ||
          customer;
        explicitCustomers.push(display);
      }
    }

    const autoCustomers: string[] = [];
    for (const rec of records) {
      const name = String(rec.name || "").trim();
      if (!name) continue;
      const tokens = new Set<string>();
      for (const value of [name, ...(rec.aliases || [])]) {
        for (const token of normalizedTokens(value)) tokens.add(token);
      }
      if (accountMatchesCustomer(acc.name, tokens)) autoCustomers.push(name);
    }

    const linkedCustomers = Array.from(new Set(explicitCustomers.length ? explicitCustomers : autoCustomers));
    const linkSource = explicitCustomers.length
      ? "explicit"
      : autoCustomers.length
        ? "name-match"
        : isLinked
          ? "default"
          : "none";

    subAccounts.push({
      accountId: acc.accountId,
      name: acc.name,
      region: acc.region,
      isLinkedDefault: isLinked,
      linkSource,
      linkedCustomers,
    });
  }

  subAccounts.sort(
    (a, b) =>
      Number(b.isLinkedDefault) - Number(a.isLinkedDefault) ||
      a.name.localeCompare(b.name)
  );
  return { subAccounts, explicitMappings };
}

const liveCache = new Map<string, { ts: number; result: LiveTrafficResult }>();
const LIVE_CACHE_TTL_MS = 60 * 1000;
const LIVE_CACHE_MAX = 80;

/**
 * Query New Relic live for an event window and return request counts by
 * canonical customer + endpoint. Customers are routed to the New Relic
 * account that owns them (explicit mapping, account-name match, or the linked
 * default account).
 */
export async function queryLiveTrafficByCustomerEndpoint(
  startMs: number,
  endMs: number,
  customer?: string
): Promise<LiveTrafficResult> {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return { ok: false, rows: [], totalRequests: 0, matchedRequests: 0, error: "Invalid window" };
  }
  const customerKey = String(customer || "").trim().toLowerCase();
  const cacheKey = `${startMs}|${Math.floor(endMs / 60000)}|${customerKey || "*"}`;
  const cached = liveCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < LIVE_CACHE_TTL_MS) return cached.result;

  const startIso = new Date(startMs).toISOString().slice(0, 19).replace("T", " ");
  const endIso = new Date(endMs).toISOString().slice(0, 19).replace("T", " ");

  const cfg = await loadConfig();
  const q = buildWindowQuery(cfg.query, startIso, endIso);

  const { accounts: queryAccounts, fallbackAccounts } = await resolveLiveAccounts(customer);
  if (!queryAccounts.length) {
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
  const queriedKeys = new Set<string>();

  async function runAccounts(accountList: LiveAccount[]): Promise<void> {
    for (const account of accountList) {
      const key = `${account.region}|${account.accountId}`;
      if (queriedKeys.has(key)) continue;
      queriedKeys.add(key);
      try {
        const results = await runNrql(
          { apiKey: account.apiKey, accountId: account.accountId, region: account.region },
          q
        );
        accountsQueried += 1;
        for (const row of results) {
          const count = readCount(row);
          if (count <= 0) continue;
          totalRequests += count;
          const facets = readFacets(row);
          const resolved = resolveFacet(facets, cfg, ctx);
          if (!resolved.customer) continue;
          matchedRequests += count;

          const resolvedCustomerKey = resolved.customer.toLowerCase();
          const endpointKey = resolved.endpoint.toLowerCase();
          const rowKey = `${resolvedCustomerKey}|${endpointKey}`;
          const cur = agg.get(rowKey);
          if (cur) cur.requests += count;
          else agg.set(rowKey, { customer: resolved.customer, endpoint: resolved.endpoint, requests: count });
        }
      } catch (err) {
        accountErrors.push(
          `${account.name || account.accountId}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  }

  await runAccounts(queryAccounts);

  // If routing matched an account but it has no rows for this window, also
  // try the linked default account(s) in case the customer lives there.
  if (customerKey && agg.size === 0 && fallbackAccounts.length) {
    await runAccounts(fallbackAccounts);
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
