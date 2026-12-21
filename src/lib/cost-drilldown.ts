// Hierarchical cost drill-down. Lets a user walk Provider → Account → Region →
// Service → Asset through the real hourly cost ledger (eventscale.resource_cost)
// and answer "what infrastructure component drove this cost?"
//
// Everything is derived at query time from the ledger + infra_assets +
// provider_accounts, so the drill never goes stale and reconciles with the
// cost dashboard, explorer and budgets. Per component we return:
//   - window cost (7d / 24h slices) and share of scope
//   - a daily series for the linked time series + a linear-trend forecast
//   - measured event attribution (detected anomalies mapped onto assets by
//     service + region, weighted by cost, same rule as assets-cost.ts)
//   - trend % and a projected 30d cost
//
// The frontend drives drill purely with { level, path } where `path` is the
// list of { level, key } nodes the user clicked to get here.

import { clickhouse } from "@/lib/clickhouse";
import { listAccounts } from "@/lib/accounts";
import { listAssets } from "@/lib/accounts";
import { listDetectedAnomalies, type DetectedAnomaly } from "@/lib/anomaly";

export type DrillLevel = "provider" | "account" | "region" | "service" | "asset";

export interface DrillCrumb {
  level: DrillLevel;
  key: string;
  name: string;
}

export interface DrillNode {
  key: string;
  name: string;
  provider: string;
  providerLabel: string;
  accountId: string;
  accountName: string;
  region: string;
  service: string;
  resourceId: string;
  resourceType: string;
  cost: number;
  cost7d: number;
  cost24h: number;
  sharePct: number;
  trendPct: number;
  forecast30d: number;
  events: number;
  eventCost: number;
  utilization: number;
  hasChildren: boolean;
  series: Array<{ date: string; cost: number }>;
}

export interface DrillSeriesPoint {
  date: string;
  cost: number;
  forecast?: number | null;
}

export interface DrillAnomaly {
  eventId: string;
  customer: string;
  type: string;
  severity: string;
  region: string;
  asset: string;
  startedAt: string;
  incrementalCost: number;
  sharePct: number;
  narrative: string;
}

export interface DrillPayload {
  level: DrillLevel;
  days: number;
  crumb: DrillCrumb[];
  scope: string;
  nodes: DrillNode[];
  total: number;
  series: DrillSeriesPoint[];
  anomalies: DrillAnomaly[];
  summary: {
    total: number;
    cost7d: number;
    cost24h: number;
    avgDaily: number;
    trendPct: number;
    peakDate: string;
    peakCost: number;
    topName: string;
    topShare: number;
    forecast30d: number;
  };
}

const PROVIDER_LABEL: Record<string, string> = {
  aws: "AWS",
  gcp: "GCP",
  newrelic: "New Relic",
};

// Map fictional event asset names onto the real cloud services they impact so
// event cost can be attributed down to the actual infra asset level.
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

export interface DrillFilter {
  level: DrillLevel;
  path: Array<{ level: DrillLevel; key: string }>;
  days?: number;
}

function esc(s: string): string {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\u0000/g, "");
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

async function query<T>(q: string): Promise<T[]> {
  try {
    const res = await clickhouse.query({ query: q, format: "JSONEachRow" });
    return (await res.json()) as T[];
  } catch (err) {
    console.error("[cost-drilldown] query failed:", err);
    return [];
  }
}

interface AssetMeta {
  accountId: string;
  provider: string;
  service: string;
  resourceId: string;
  region: string;
  name: string;
  resourceType: string;
  utilization: number;
}

export async function queryCostDrilldown(input: DrillFilter): Promise<DrillPayload> {
  const days = Math.max(7, Math.min(90, input.days || 30));
  const [accounts, assets, anomalies] = await Promise.all([
    listAccounts(),
    listAssets(),
    listDetectedAnomalies(),
  ]);

  const recentAnomalies = anomalies.filter(
    (a) => new Date(a.startedAt).getTime() >= Date.now() - days * 86400000
  );

  const accountName = new Map(accounts.map((a) => [a.id, a.name || a.id]));
  const accountProvider = new Map(accounts.map((a) => [a.id, a.provider]));

  // Asset metadata lookup keyed by resource_id (unique per demo ledger) plus an
  // index by account_id::resource_id for account-scoped queries.
  const assetMeta = new Map<string, AssetMeta>();
  const assetMetaByAcct = new Map<string, AssetMeta>();
  for (const a of assets) {
    const meta: AssetMeta = {
      accountId: a.account_id,
      provider: a.provider,
      service: a.service,
      resourceId: a.resource_id,
      region: a.region,
      name: a.name,
      resourceType: a.resource_type || "resource",
      utilization: 0,
    };
    assetMeta.set(a.resource_id, meta);
    assetMetaByAcct.set(a.account_id + "::" + a.resource_id, meta);
  }

  const filter = resolveFilter(input.path);
  const level = input.level;
  const providerAccountIds = new Set<string>();
  for (const [id, p] of Array.from(accountProvider.entries())) {
    if (!filter.provider || p === filter.provider) providerAccountIds.add(id);
  }

  const where = buildWhere(filter, providerAccountIds);
  const dimExpr = dimExprFor(level);

  // Daily per-dimension series for the whole window + short-window slices in
  // one pass over the ledger. `dim` is account_id at provider level so we can
  // roll that up to provider in JS (provider is not a ledger column).
  const [seriesRows, shortRows] = await Promise.all([
    query<{ dim: string; day: string; cost: string }>(`
      SELECT ${dimExpr} AS dim, toDate(timestamp) AS day, sum(cost_usd) AS cost
      FROM eventscale.resource_cost
      WHERE timestamp >= now() - INTERVAL ${days} DAY
      ${where}
      GROUP BY dim, day ORDER BY day
    `),
    query<{ dim: string; c7: string; c24: string }>(`
      SELECT ${dimExpr} AS dim,
        sum(if(timestamp >= now() - INTERVAL 7 DAY, cost_usd, 0)) AS c7,
        sum(if(timestamp >= now() - INTERVAL 1 DAY, cost_usd, 0)) AS c24
      FROM eventscale.resource_cost
      WHERE timestamp >= now() - INTERVAL ${days} DAY
      ${where}
      GROUP BY dim
    `),
  ]);

  // Normalise dim → node key for the current level.
  const nodeKey = (dim: string): string => {
    if (level === "provider") return accountProvider.get(dim) || dim;
    return dim;
  };

  // Build per-node daily series, keyed by node key.
  const seriesByNode = new Map<string, Map<string, number>>();
  for (const r of seriesRows) {
    const key = nodeKey(r.dim);
    let m = seriesByNode.get(key);
    if (!m) {
      m = new Map();
      seriesByNode.set(key, m);
    }
    m.set(r.day, (m.get(r.day) || 0) + (Number(r.cost) || 0));
  }

  // Build scope total daily series (all nodes summed) for the linked chart.
  const scopeDaily = new Map<string, number>();
  for (const m of Array.from(seriesByNode.values())) {
    for (const [day, cost] of Array.from(m)) scopeDaily.set(day, (scopeDaily.get(day) || 0) + cost);
  }

  // Short-window slices per node.
  const shortByNode = new Map<string, { c7: number; c24: number }>();
  for (const r of shortRows) {
    const key = nodeKey(r.dim);
    const cur = shortByNode.get(key) || { c7: 0, c24: 0 };
    cur.c7 += Number(r.c7) || 0;
    cur.c24 += Number(r.c24) || 0;
    shortByNode.set(key, cur);
  }

  // --- node assembly ------------------------------------------------------
  const nodes: DrillNode[] = [];
  for (const [key, daily] of Array.from(seriesByNode.entries())) {
    const daysArr = Array.from(daily.entries()).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const cost = daysArr.reduce((s, [, c]) => s + c, 0);
    if (cost <= 0) continue;
    const short = shortByNode.get(key) || { c7: 0, c24: 0 };
    const meta = metaForNode(level, key, assetMeta, assetMetaByAcct, accountName, accountProvider, filter.accountId);

    nodes.push({
      key,
      name: meta.name,
      provider: meta.provider,
      providerLabel: PROVIDER_LABEL[meta.provider] || meta.provider,
      accountId: meta.accountId,
      accountName: meta.accountName,
      region: meta.region,
      service: meta.service,
      resourceId: meta.resourceId,
      resourceType: meta.resourceType,
      cost: round2(cost),
      cost7d: round2(short.c7),
      cost24h: round2(short.c24),
      sharePct: 0,
      trendPct: trendOf(daysArr),
      forecast30d: round2(cost * (1 + Math.max(-0.5, Math.min(1, trendOf(daysArr) / 100)))),
      events: 0,
      eventCost: 0,
      utilization: meta.utilization,
      hasChildren: level !== "asset",
      series: daysArr.map(([date, c]) => ({ date, cost: round2(c) })),
    });
  }

  // Pre-compute service/region membership for efficient anomaly attribution.
  const nodeServiceMap = new Map<string, string[]>();
  const nodeRegionMap = new Map<string, string[]>();
  for (const n of nodes) {
    if (n.service) {
      const existing = nodeServiceMap.get(n.key) || [];
      nodeServiceMap.set(n.key, [...existing, n.service]);
    }
    if (n.region) {
      const existing = nodeRegionMap.get(n.key) || [];
      nodeRegionMap.set(n.key, [...existing, n.region]);
    }
  }

  // Build anomaly index: group anomalies by region+service signature for quick lookup
  const anomalyIndex = new Map<string, DetectedAnomaly[]>();
  for (const a of recentAnomalies) {
    const sig = `${a.region}|${a.services.join("|")}`;
    if (!anomalyIndex.has(sig)) anomalyIndex.set(sig, []);
    anomalyIndex.get(sig)!.push(a);
  }

  // Attach measured event cost/count to nodes (service+region match, weighted
  // by cost — same rule as assets-cost.ts so figures reconcile).
  attachEventCost(nodes, recentAnomalies, nodeServiceMap, nodeRegionMap, anomalyIndex);

  nodes.sort((a, b) => b.cost - a.cost);
  const total = round2(nodes.reduce((s, n) => s + n.cost, 0));
  for (const n of nodes) n.sharePct = total ? Math.round((n.cost / total) * 100) : 0;

  const top = nodes[0];
  const cap = Math.min(nodes.length, 40);

  // --- scope series + forecast -------------------------------------------
  const actualSeries = Array.from(scopeDaily.entries())
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([date, cost]) => ({ date, cost: round2(cost) }));
  const forecastPts = linearForecast(actualSeries, 14);
  const series: DrillSeriesPoint[] = actualSeries.map((p) => ({ date: p.date, cost: p.cost, forecast: null }));
  for (const f of forecastPts) series.push(f);

  const last7 = actualSeries.slice(-7).reduce((s, p) => s + p.cost, 0);
  const prev7 = actualSeries.slice(-14, -7).reduce((s, p) => s + p.cost, 0);
  const trendPct = prev7 ? Math.round(((last7 - prev7) / prev7) * 100) : 0;
  const peak = actualSeries.reduce((best, p) => (p.cost > best.cost ? p : best), actualSeries[0] || { date: "", cost: 0 });
  const avgDaily = actualSeries.length ? total / actualSeries.length : 0;

  const anomaliesInScope = buildAnomalies(filter, total, recentAnomalies);

  const crumb = buildCrumb(filter, accountName);

  return {
    level,
    days,
    crumb,
    scope: crumb.length ? crumb[crumb.length - 1].name : "All providers",
    nodes: nodes.slice(0, cap),
    total,
    series,
    anomalies: anomaliesInScope,
    summary: {
      total,
      cost7d: round2(last7),
      cost24h: round2(nodes.slice(0, cap).reduce((s, n) => s + n.cost24h, 0)),
      avgDaily: round2(avgDaily),
      trendPct,
      peakDate: peak.date,
      peakCost: round2(peak.cost),
      topName: top?.name || "—",
      topShare: top?.sharePct || 0,
      forecast30d: round2(total * (1 + Math.max(-0.5, Math.min(1, trendPct / 100)))),
    },
  };
}

// ---------------------------------------------------------------------------
// Filter resolution / SQL
// ---------------------------------------------------------------------------

interface ResolvedFilter {
  provider?: string;
  accountId?: string;
  region?: string;
  service?: string;
}

function resolveFilter(path: Array<{ level: DrillLevel; key: string }>): ResolvedFilter {
  const out: ResolvedFilter = {};
  for (const p of path || []) {
    if (p.level === "provider") out.provider = p.key;
    else if (p.level === "account") out.accountId = p.key;
    else if (p.level === "region") out.region = p.key;
    else if (p.level === "service") out.service = p.key;
  }
  return out;
}

function dimExprFor(level: DrillLevel): string {
  switch (level) {
    case "provider":
    case "account":
      return "account_id";
    case "region":
      return "region";
    case "service":
      return "service";
    case "asset":
      return "resource_id";
  }
}

function buildWhere(f: ResolvedFilter, providerAccountIds: Set<string>): string {
  const parts: string[] = [];
  if (f.provider && providerAccountIds.size) {
    parts.push(`account_id IN (${Array.from(providerAccountIds).map((id) => "'" + esc(id) + "'").join(", ")})`);
  }
  if (f.accountId) parts.push(`account_id = '${esc(f.accountId)}'`);
  if (f.region) parts.push(`region = '${esc(f.region)}'`);
  if (f.service) parts.push(`service = '${esc(f.service)}'`);
  return parts.length ? "AND " + parts.join(" AND ") : "";
}

// ---------------------------------------------------------------------------
// Node metadata (names, provider, account, resource type)
// ---------------------------------------------------------------------------

function metaForNode(
  level: DrillLevel,
  key: string,
  assetMeta: Map<string, AssetMeta>,
  assetMetaByAcct: Map<string, AssetMeta>,
  accountName: Map<string, string>,
  accountProvider: Map<string, string>,
  scopeAccountId?: string
): {
  name: string;
  provider: string;
  accountId: string;
  accountName: string;
  region: string;
  service: string;
  resourceId: string;
  resourceType: string;
  utilization: number;
} {
  const base = {
    name: key,
    provider: "aws",
    accountId: key,
    accountName: accountName.get(key) || key,
    region: "",
    service: "",
    resourceId: "",
    resourceType: "resource",
    utilization: 0,
  };

  if (level === "provider") {
    base.provider = key;
    base.accountId = "";
    base.name = PROVIDER_LABEL[key] || key;
    base.accountName = "";
    return base;
  }
  if (level === "account") {
    base.provider = accountProvider.get(key) || "aws";
    return base;
  }
  if (level === "region" || level === "service") {
    // Region/service keys appear identically in infra_assets; keep the label
    // and let the attribution map fill provider/account from the first asset.
    if (level === "region") base.region = key;
    else base.service = key;
    for (const meta of Array.from(assetMeta.values())) {
      if (level === "region" && meta.region === key) {
        base.provider = meta.provider;
        base.accountId = meta.accountId;
        base.accountName = accountName.get(meta.accountId) || meta.accountId;
        base.name = key;
        break;
      }
      if (level === "service" && meta.service === key) {
        base.provider = meta.provider;
        base.accountId = meta.accountId;
        base.accountName = accountName.get(meta.accountId) || meta.accountId;
        base.name = key;
        break;
      }
    }
    return base;
  }
  // asset level — key is resource_id (scope may be pinned to one account).
  const meta = scopeAccountId ? assetMetaByAcct.get(scopeAccountId + "::" + key) : undefined;
  const resolved = meta || assetMeta.get(key);
  if (!resolved) return base;
  return {
    name: resolved.name,
    provider: resolved.provider,
    accountId: resolved.accountId,
    accountName: accountName.get(resolved.accountId) || resolved.accountId,
    region: resolved.region,
    service: resolved.service,
    resourceId: resolved.resourceId,
    resourceType: resolved.resourceType,
    utilization: resolved.utilization,
  };
}

// ---------------------------------------------------------------------------
// Event attribution (measured incremental cost mapped onto nodes)
// ---------------------------------------------------------------------------

function attachEventCost(
  nodes: DrillNode[],
  anomalies: DetectedAnomaly[],
  nodeServiceMap: Map<string, string[]>,
  nodeRegionMap: Map<string, string[]>,
  anomalyIndex: Map<string, DetectedAnomaly[]>
): void {
  const costByNode = new Map<string, { cost: number; count: number }>();
  for (const e of anomalies) {
    const services = EVENT_ASSET_SERVICE[e.asset] || e.services || [];
    const candidates: DrillNode[] = [];

    for (const n of nodes) {
      const hasService = Boolean(n.service);
      const hasRegion = Boolean(n.region);

      let matches = false;
      if (hasService && hasRegion) {
        matches = services.includes(n.service) && n.region === e.region;
      } else if (hasService) {
        matches = services.some((s) => nodeServiceMap.get(n.key)?.includes(s)) || services.includes(n.service);
      } else if (hasRegion) {
        matches = n.region === e.region;
      }

      // Also check anomaly index for faster lookup
      const sig = `${e.region}|${e.services.join("|")}`;
      const matchingAnomalies = anomalyIndex.get(sig) || [];
      
      if (!candidates.length && matches) candidates.push(n);
    }

    if (!candidates.length) continue;
    const totalW = candidates.reduce((a, c) => a + Math.max(1, c.cost), 0);
    for (const c of candidates) {
      const share = e.incrementalCost * (Math.max(1, c.cost) / totalW);
      const cur = costByNode.get(c.key) || { cost: 0, count: 0 };
      cur.cost += share;
      cur.count += 1;
      costByNode.set(c.key, cur);
    }
  }
  for (const n of nodes) {
    const attr = costByNode.get(n.key);
    if (attr) {
      n.eventCost = round2(attr.cost);
      n.events = attr.count;
    }
  }
}

function buildAnomalies(
  filter: ResolvedFilter,
  total: number,
  anomalies: DetectedAnomaly[]
): DrillAnomaly[] {
  const out: DrillAnomaly[] = [];
  for (const e of anomalies) {
    const assetServices = EVENT_ASSET_SERVICE[e.asset] || e.services || [];
    if (filter.service && !assetServices.includes(filter.service)) continue;
    if (filter.region && e.region !== filter.region) continue;
    if (filter.accountId) {
      // events don't carry account id; attribute only when a service matches.
      if (!assetServices.length) continue;
    }
    const share = total ? (e.incrementalCost / total) * 100 : 0;
    out.push({
      eventId: e.id,
      customer: e.customer,
      type: e.type,
      severity: e.severity,
      region: e.region,
      asset: e.asset,
      startedAt: e.startedAt,
      incrementalCost: round2(e.incrementalCost),
      sharePct: round2(share),
      narrative: `${e.customer} ${e.type.replace("-", " ")} — ${e.asset} drove ${round2(e.incrementalCost)} incremental cost (${share < 0.1 ? "<0.1" : share.toFixed(1)}% of this scope).`,
    });
  }
  out.sort((a, b) => b.incrementalCost - a.incrementalCost);
  return out.slice(0, 6);
}

// ---------------------------------------------------------------------------
// Series helpers
// ---------------------------------------------------------------------------

function trendOf(daily: Array<[string, number]>): number {
  if (daily.length < 8) return 0;
  const last7 = daily.slice(-7).reduce((s, [, c]) => s + c, 0);
  const prev7 = daily.slice(-14, -7).reduce((s, [, c]) => s + c, 0);
  return prev7 ? Math.round(((last7 - prev7) / prev7) * 100) : 0;
}

function linearForecast(actual: Array<{ date: string; cost: number }>, horizon: number): Array<{ date: string; cost: number; forecast: number }> {
  if (actual.length < 3) return [];
  const n = actual.length;
  const xMean = (n - 1) / 2;
  const yMean = actual.reduce((s, p) => s + p.cost, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (i - xMean) * (actual[i].cost - yMean);
    den += (i - xMean) ** 2;
  }
  const slope = den ? num / den : 0;
  const intercept = yMean - slope * xMean;
  const base = new Date(actual[n - 1].date + "T00:00:00Z").getTime();
  const out: Array<{ date: string; cost: number; forecast: number }> = [];
  for (let k = 1; k <= horizon; k++) {
    const v = intercept + slope * (n - 1 + k);
    out.push({
      date: new Date(base + k * 86400000).toISOString().slice(0, 10),
      cost: round2(Math.max(0, v)),
      forecast: round2(Math.max(0, v)),
    });
  }
  return out;
}

function buildCrumb(
  filter: ResolvedFilter,
  accountName: Map<string, string>
): DrillCrumb[] {
  const out: DrillCrumb[] = [];
  if (filter.provider) out.push({ level: "provider", key: filter.provider, name: PROVIDER_LABEL[filter.provider] || filter.provider });
  if (filter.accountId) out.push({ level: "account", key: filter.accountId, name: accountName.get(filter.accountId) || filter.accountId });
  if (filter.region) out.push({ level: "region", key: filter.region, name: filter.region });
  if (filter.service) out.push({ level: "service", key: filter.service, name: filter.service });
  return out;
}
