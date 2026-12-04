import { clickhouse } from "@/lib/clickhouse";
import { hourlyResourceCost } from "@/lib/mock";
import { isMockEnabled } from "@/lib/mock-mode";
import { listAssets } from "@/lib/accounts";
import { eventCostsAsync } from "@/lib/events";

export interface AssetCostRow {
  id: string;
  accountId: string;
  accountName: string;
  provider: string;
  service: string;
  resourceId: string;
  region: string;
  name: string;
  resourceType: string;
  estMonthlyCost: number;
  cost30d: number;
  cost7d: number;
  cost24h: number;
  hourlyAvg: number;
  utilization: number;
  eventCost: number;
  eventCount: number;
  metadata: Record<string, unknown>;
}

export interface AssetsCostData {
  summary: {
    total: number;
    cost30d: number;
    cost7d: number;
    estMonthly: number;
    eventCost: number;
    eventCount: number;
    avgUtilization: number;
  };
  byService: Array<{ key: string; cost: number; count: number }>;
  byProvider: Array<{ key: string; cost: number; count: number }>;
  byRegion: Array<{ key: string; cost: number; count: number }>;
  assets: AssetCostRow[];
}

export interface AssetDetail {
  asset: AssetCostRow;
  hourly: Array<{ time: string; cost: number }>;
  events: Array<{ id: string; customer: string; type: string; region: string; startedAt: string; costImpact: number; share: number }>;
}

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

function eventService(assetName: string): string[] {
  if (EVENT_ASSET_SERVICE[assetName]) return EVENT_ASSET_SERVICE[assetName];
  const key = Object.keys(EVENT_ASSET_SERVICE).find((k) => assetName.includes(k));
  return key ? EVENT_ASSET_SERVICE[key] : [];
}

export interface EventAttribution {
  cost: number;
  count: number;
  eventIds: string[];
}

export function attributeEventCost(events: Array<{ id: string; asset: string; region: string; costImpact: number }>, assets: AssetCostRow[]): Map<string, EventAttribution> {
  const out = new Map<string, EventAttribution>();
  for (const e of events) {
    const services = eventService(e.asset);
    if (!services.length) continue;
    let candidates = assets.filter((a) => services.includes(a.service) && a.region === e.region);
    if (!candidates.length) candidates = assets.filter((a) => services.includes(a.service));
    if (!candidates.length) continue;
    const totalW = candidates.reduce((a, x) => a + Math.max(1, x.cost30d), 0);
    for (const c of candidates) {
      const key = c.accountId + "::" + c.resourceId;
      const share = e.costImpact * (Math.max(1, c.cost30d) / totalW);
      const cur = out.get(key) || { cost: 0, count: 0, eventIds: [] };
      cur.cost += share;
      cur.count += 1;
      cur.eventIds.push(e.id);
      out.set(key, cur);
    }
  }
  return out;
}

async function costAggregates(): Promise<Map<string, { c30: number; c7: number; c24: number }>> {
  const map = new Map<string, { c30: number; c7: number; c24: number }>();
  try {
    const result = await clickhouse.query({
      query: `SELECT account_id, resource_id,
        sum(if(timestamp >= now() - INTERVAL 30 DAY, cost_usd, 0)) AS c30,
        sum(if(timestamp >= now() - INTERVAL 7 DAY, cost_usd, 0)) AS c7,
        sum(if(timestamp >= now() - INTERVAL 1 DAY, cost_usd, 0)) AS c24
      FROM eventscale.resource_cost
      WHERE timestamp >= now() - INTERVAL 30 DAY
      GROUP BY account_id, resource_id`,
      format: "JSONEachRow",
    });
    const rows = (await result.json()) as Array<{ account_id: string; resource_id: string; c30: string; c7: string; c24: string }>;
    for (const r of rows) map.set(r.account_id + "::" + r.resource_id, { c30: Number(r.c30) || 0, c7: Number(r.c7) || 0, c24: Number(r.c24) || 0 });
  } catch (err) {
    console.error("[assets-cost] aggregate failed:", err);
  }
  return map;
}

export async function listAssetsCost(filters?: { provider?: string; service?: string; region?: string; accountId?: string; q?: string }): Promise<AssetsCostData> {
  const all = await listAssets(filters?.accountId, filters?.provider);
  const agg = await costAggregates();
  const events = await eventCostsAsync();

  const assets: AssetCostRow[] = all
    .filter((a) => {
      if (filters?.service && a.service !== filters.service) return false;
      if (filters?.region && a.region !== filters.region) return false;
      if (filters?.q) {
        const q = filters.q.toLowerCase();
        if (!a.name.toLowerCase().includes(q) && !(a.resourceId as string).toLowerCase().includes(q) && !a.service.toLowerCase().includes(q)) return false;
      }
      return true;
    })
    .map((a) => {
      const meta = safeJson(a.metadata);
      const key = a.account_id + "::" + a.resource_id;
      const c = agg.get(key);
      // AWS Cost Explorer only reports cost by service+region (resource_cost's
      // resource_id is a synthetic "ce:<service>" key), so it never lines up
      // with a real per-resource id here. Fall back to the asset's own cost
      // estimate rather than reporting $0 for every asset.
      const estMonthly = Number(a.est_monthly_cost) || 0;
      const cost30d = c?.c30 ?? estMonthly;
      const cost7d = c?.c7 ?? estMonthly * (7 / 30);
      const cost24h = c?.c24 ?? estMonthly / 30;
      const cpu = meta.cpu_util != null ? Number(meta.cpu_util) : null;
      const utilization = cpu != null ? cpu : 0;
      return {
        id: a.id as string,
        accountId: a.account_id,
        accountName: "",
        provider: a.provider,
        service: a.service,
        resourceId: a.resource_id,
        region: a.region,
        name: a.name,
        resourceType: a.resource_type,
        estMonthlyCost: Number(a.est_monthly_cost) || 0,
        cost30d: round2(cost30d),
        cost7d: round2(cost7d),
        cost24h: round2(cost24h),
        hourlyAvg: round2(cost30d / 30 / 24),
        utilization,
        eventCost: 0,
        eventCount: 0,
        metadata: meta,
      };
    });

  const attr = attributeEventCost(events, assets);
  for (const a of assets) {
    const key = a.accountId + "::" + a.resourceId;
    const e = attr.get(key);
    if (e) {
      a.eventCost = round2(e.cost);
      a.eventCount = e.count;
    }
  }

  // Account display names
  try {
    const res = await clickhouse.query({ query: "SELECT id, name FROM eventscale.provider_accounts FINAL WHERE enabled = 1", format: "JSONEachRow" });
    const rows = (await res.json()) as Array<{ id: string; name: string }>;
    const byId = new Map(rows.map((r) => [r.id, r.name]));
    for (const a of assets) a.accountName = byId.get(a.accountId) || a.accountId;
  } catch {
    /* ignore */
  }

  const cost30d = assets.reduce((a, x) => a + x.cost30d, 0);
  const cost7d = assets.reduce((a, x) => a + x.cost7d, 0);
  const estMonthly = assets.reduce((a, x) => a + x.estMonthlyCost, 0);
  const eventCost = assets.reduce((a, x) => a + x.eventCost, 0);
  const eventCount = assets.reduce((a, x) => a + x.eventCount, 0);

  const group = (k: (a: AssetCostRow) => string) => {
    const m = new Map<string, { cost: number; count: number }>();
    for (const a of assets) {
      const g = k(a);
      const cur = m.get(g) || { cost: 0, count: 0 };
      cur.cost += a.cost30d;
      cur.count += 1;
      m.set(g, cur);
    }
    return Array.from(m.entries())
      .map(([key, v]) => ({ key, cost: round2(v.cost), count: v.count }))
      .sort((a, b) => b.cost - a.cost);
  };

  return {
    summary: {
      total: assets.length,
      cost30d: round2(cost30d),
      cost7d: round2(cost7d),
      estMonthly: round2(estMonthly),
      eventCost: round2(eventCost),
      eventCount,
      avgUtilization: assets.length ? round2(assets.reduce((a, x) => a + x.utilization, 0) / assets.length) : 0,
    },
    byService: group((a) => a.service),
    byProvider: group((a) => a.provider),
    byRegion: group((a) => a.region),
    assets: [...assets].sort((a, b) => b.cost30d - a.cost30d),
  };
}

export async function getAssetDetail(accountId: string, resourceId: string): Promise<AssetDetail> {
  const data = await listAssetsCost({ accountId });
  const asset = data.assets.find((a) => a.resourceId === resourceId) || data.assets.find((a) => a.accountId === accountId && a.resourceId === resourceId);
  if (!asset) {
    // Try without account filter
    const all = await listAssetsCost();
    const found = all.assets.find((a) => a.resourceId === resourceId && (accountId === "any" || a.accountId === accountId));
    if (!found) throw new Error("Asset not found");
    return getAssetDetail(found.accountId, found.resourceId);
  }

  let hourly: Array<{ time: string; cost: number }> = [];
  try {
    const result = await clickhouse.query({
      query: `SELECT toStartOfHour(timestamp) AS t, sum(cost_usd) AS c
        FROM eventscale.resource_cost
        WHERE account_id = '${esc(accountId)}' AND resource_id = '${esc(resourceId)}' AND timestamp >= now() - INTERVAL 7 DAY
        GROUP BY t ORDER BY t`,
      format: "JSONEachRow",
    });
    const rows = (await result.json()) as Array<{ t: string; c: string }>;
    if (rows.length) {
      hourly = rows.map((r) => ({ time: r.t, cost: round2(Number(r.c) || 0) }));
    }
  } catch (err) {
    console.error("[assets-cost] hourly failed:", err);
  }
  if (hourly.length === 0 && isMockEnabled()) {
    const now = Math.floor(Date.now() / 3600000);
    for (let h = 167; h >= 0; h--) {
      const t = new Date((now - h) * 3600000).toISOString();
      hourly.push({ time: t, cost: round2(hourlyResourceCost(accountId + ":" + resourceId, now - h, asset.cost30d / 30)) });
    }
  }

  const allEvents = await eventCostsAsync();
  const events = allEvents
    .map((e) => {
      const services = eventService(e.asset);
      if (!services.length || !services.includes(asset.service)) return null;
      return { e, sameRegion: e.region === asset.region };
    })
    .filter((x): x is { e: (typeof allEvents)[number]; sameRegion: boolean } => x !== null)
    .map(({ e, sameRegion }) => ({
      id: e.id,
      customer: e.customer,
      type: e.type,
      region: e.region,
      startedAt: e.startedAt,
      costImpact: round2(e.costImpact),
      share: round2(sameRegion ? 100 : 100 / 3),
    }));

  return { asset, hourly, events };
}

function safeJson(s: string): Record<string, unknown> {
  try {
    return JSON.parse(s || "{}");
  } catch {
    return {};
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function esc(s: string): string {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\u0000/g, "");
}
