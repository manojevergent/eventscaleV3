// Customer attribution for the cost ledger.
//
// The cost ledger is written from AWS Cost Explorer, so its `service` column
// carries Cost Explorer's billing names ("Amazon Elastic Compute Cloud -
// Compute") while the asset inventory carries AWS API names ("AmazonEC2").
// Those two namespaces are disjoint, which is why joining the ledger to
// `infra_assets` on service name silently matched nothing and every customer
// view read "Unmapped". Joining on `resource_id` is no better: the ledger's
// resource_id is a synthetic `ce:<service>` marker, never an asset id.
//
// This module resolves that once, in one place, so the Cost Explorer and the
// planned-event costing cannot drift apart. The split is proportional: a
// ledger line is divided across customers in proportion to the estimated
// monthly spend of the assets they own in that service, so the attributed
// figures always sum back to the billed total.
//
// Attribution falls back in steps, because the asset inventory only covers the
// services and regions somebody actually imported assets for:
//   1. (service, region) — the most precise split available
//   2. (service)        — a service present in another region
//   3. "Unmapped"       — nothing in the inventory covers this line

import { chSelect } from "@/lib/clickhouse";

export const UNMAPPED = "Unmapped";

/**
 * Cost Explorer billing name -> AWS API service name, matching the `service`
 * column written by the asset inventory collectors.
 */
const CE_SERVICE_TO_API: Record<string, string> = {
  "Amazon Elastic Compute Cloud": "AmazonEC2",
  "EC2 - Other": "AmazonEC2",
  "Amazon Relational Database Service": "AmazonRDS",
  "Amazon Simple Storage Service": "AmazonS3",
  "Amazon Virtual Private Cloud": "AmazonVPC",
  "Amazon Elastic Container Service": "AmazonECS",
  "Amazon Elastic Container Registry (ECR)": "AmazonECR",
  "AmazonEC2 Container Registry (ECR)": "AmazonECR",
  "Amazon Elastic Load Balancing": "AmazonELB",
  "Amazon ElastiCache": "AmazonElastiCache",
  "AmazonCloudWatch": "AmazonCloudWatch",
  "Amazon Managed Service for Prometheus": "AmazonPrometheus",
  "Amazon Managed Streaming for Apache Kafka": "AmazonMSK",
  "Amazon DocumentDB (with MongoDB compatibility)": "AmazonDocDB",
  "Amazon Kinesis Firehose": "AmazonKinesisFirehose",
  "Amazon Kinesis": "AmazonKinesis",
  "Amazon OpenSearch Service": "AmazonES",
  "Amazon Redshift": "AmazonRedshift",
  "Amazon SageMaker": "AmazonSageMaker",
  "Amazon Route 53": "AmazonRoute53",
  "Amazon Simple Notification Service": "AmazonSNS",
  "Amazon Simple Queue Service": "AmazonSQS",
  "Amazon Simple Email Service": "AmazonSES",
  "Amazon Simple Workflow Service": "AmazonSimpleWorkflow",
  "Amazon Athena": "AmazonAthena",
  "Amazon CloudFront": "AmazonCloudFront",
  "Amazon Directory Service": "AmazonDirectoryService",
  "Amazon Connect": "AmazonConnect",
  "Amazon Detective": "AmazonDetective",
  "Amazon Global Accelerator": "AmazonGA",
  "Amazon Keyspaces (for Apache Cassandra)": "AmazonKeyspaces",
  "Amazon Lex": "AmazonLex",
  "Amazon Lightsail": "AmazonLightsail",
  "Amazon Macie": "AmazonMacie",
  "Amazon DataZone": "AmazonDataZone",
  "Amazon API Gateway": "AmazonAPIGateway",
  "Amazon QuickSight": "AmazonQuickSight",
  "Amazon Glacier": "AmazonGlacier",
};

export interface AttributedHourRow {
  hour: string;
  customer: string;
  /** Ledger service name (Cost Explorer billing name). */
  service: string;
  region: string;
  cost: number;
}

interface WeightRow {
  api_service: string;
  region: string;
  customer: string;
  w: string;
}

// ponytail: weights only change on scrape; 15 min avoids 3 FINAL-join queries per 5-min window
const WEIGHTS_CACHE_TTL_MS = 900_000;
let weightsCache: { ts: number; byServiceRegion: Map<string, WeightRow[]>; byService: Map<string, WeightRow[]> } | null = null;

/**
 * Per-customer spend weight for each (asset service, region) the inventory
 * covers. Cached: the inventory changes on scrape, not per request.
 */
async function loadWeights(): Promise<{
  byServiceRegion: Map<string, WeightRow[]>;
  byService: Map<string, WeightRow[]>;
}> {
  if (weightsCache && Date.now() - weightsCache.ts < WEIGHTS_CACHE_TTL_MS) return weightsCache;

  const byServiceRegion = new Map<string, WeightRow[]>();
  const byService = new Map<string, WeightRow[]>();

  try {
    const rows = await chSelect<WeightRow>(
      `SELECT ia.service AS api_service, ia.region AS region, lower(c.name) AS customer,
              sum(ia.est_monthly_cost * l.share) AS w
       FROM eventscale.infra_assets ia FINAL
       INNER JOIN eventscale.customer_asset_links l FINAL
         ON l.asset_id = ia.id AND l.unlinked = 0 AND l.customer_id != ''
       INNER JOIN eventscale.customers c FINAL
         ON c.id = l.customer_id AND c.name != ''
       WHERE ia.est_monthly_cost > 0
       GROUP BY api_service, region, customer`
    );
    for (const r of rows) {
      const key = `${r.api_service}|${r.region}`;
      const list = byServiceRegion.get(key) || [];
      list.push(r);
      byServiceRegion.set(key, list);

      const sList = byService.get(r.api_service) || [];
      sList.push(r);
      byService.set(r.api_service, sList);
    }
  } catch (err) {
    console.error("[attributed-cost] weight query failed:", err);
  }

  weightsCache = { ts: Date.now(), byServiceRegion, byService };
  return weightsCache;
}

export function invalidateAttributionCache(): void {
  weightsCache = null;
}

function share(rows: WeightRow[], scope: "service-region" | "service"): Map<string, number> {
  const total = rows.reduce((s, r) => s + (Number(r.w) || 0), 0);
  if (!(total > 0)) return new Map();

  // A customer can hold assets in several regions of the same service, so the
  // service-wide scope has to fold them together before dividing.
  const weight = new Map<string, number>();
  for (const r of rows) {
    const key = scope === "service-region" ? `${r.customer}|${r.region}` : r.customer;
    weight.set(key, (weight.get(key) || 0) + (Number(r.w) || 0));
  }

  const byCustomer = new Map<string, number>();
  for (const [key, w] of weight) {
    const customer = scope === "service-region" ? key.slice(0, key.lastIndexOf("|")) : key;
    byCustomer.set(customer, (byCustomer.get(customer) || 0) + w);
  }

  const out = new Map<string, number>();
  for (const [customer, w] of byCustomer) out.set(customer, w / total);
  return out;
}

function lookupShare(
  byServiceRegion: Map<string, WeightRow[]>,
  byService: Map<string, WeightRow[]>,
  apiService: string,
  region: string
): Map<string, number> | null {
  const sr = byServiceRegion.get(`${apiService}|${region}`);
  if (sr && sr.length) return share(sr, "service-region");
  const s = byService.get(apiService);
  if (s && s.length) return share(s, "service");
  return null;
}

/** Translate a Cost Explorer service name to the asset inventory's name. */
export function toApiService(ceService: string): string {
  const direct = CE_SERVICE_TO_API[ceService];
  if (direct) return direct;
  // Longest-prefix match for names with a sub-product suffix, e.g.
  // "Amazon Elastic Compute Cloud - Compute" or "Contact Lens for Amazon Connect".
  let best: string | null = null;
  for (const ce of Object.keys(CE_SERVICE_TO_API)) {
    if (ceService.startsWith(ce) && (!best || ce.length > best.length)) best = ce;
  }
  return best ? CE_SERVICE_TO_API[best] : ceService;
}

interface LedgerRow {
  hour: string;
  service: string;
  region: string;
  cost: string;
}

export interface HourlyCostQuery {
  fromMs: number;
  toMs: number;
  customer?: string;
}

/**
 * Hourly ledger cost for [fromMs, toMs), split across customers and carrying the
 * ledger's own service and region dimensions.
 *
 * This is the single definition of "cost of a window" in the app: the Cost
 * Explorer and the planned-event costing both call it, which is what makes the
 * two reconcile. Every breakdown (by customer / service / region) is folded out
 * of this one series, so a filtered view can never disagree with the headline.
 */
export async function attributedHourlyCost(q: HourlyCostQuery): Promise<AttributedHourRow[]> {
  const from = chTime(q.fromMs);
  const to = chTime(q.toMs);

  const [rows, weights] = await Promise.all([
    chSelect<LedgerRow>(
      `SELECT toStartOfHour(timestamp) AS hour, service, region, sum(cost_usd) AS cost
       FROM eventscale.resource_cost
       WHERE timestamp >= {from:String} AND timestamp < {to:String}
       GROUP BY hour, service, region`,
      { from, to }
    ),
    loadWeights(),
  ]);

  const wanted = (q.customer || "").trim().toLowerCase();
  const out: AttributedHourRow[] = [];

  for (const r of rows) {
    const cost = Number(r.cost) || 0;
    if (cost === 0) continue;
    const shares = lookupShare(weights.byServiceRegion, weights.byService, toApiService(r.service), r.region);

    if (!shares) {
      if (wanted && wanted !== UNMAPPED) continue;
      out.push({ hour: r.hour, customer: UNMAPPED, service: r.service, region: r.region, cost });
      continue;
    }
    for (const [customer, frac] of shares) {
      if (wanted && customer !== wanted) continue;
      out.push({ hour: r.hour, customer, service: r.service, region: r.region, cost: cost * frac });
    }
  }
  return out;
}

export interface CustomerHourCostRow {
  hour: string;
  customer: string;
  cost: number;
}

/**
 * Customer-attributed hourly spend for a range, aggregated inside ClickHouse
 * (mapped to asset-inventory service names before grouping) so wide ranges
 * don't materialise one row per service/region/customer in Node.
 */
export async function attributedCustomerHourlyCosts(q: HourlyCostQuery): Promise<CustomerHourCostRow[]> {
  const from = chTime(q.fromMs);
  const to = chTime(q.toMs);

  const weights = await loadWeights();
  let services: Array<{ service: string }> = [];
  try {
    services = await chSelect<{ service: string }>(
      `SELECT DISTINCT service
       FROM eventscale.resource_cost
       WHERE timestamp >= {from:String} AND timestamp < {to:String}`,
      { from, to }
    );
  } catch (err) {
    console.error("[attributed-cost] service list failed:", err);
    return [];
  }

  const fromNames: string[] = [];
  const toNames: string[] = [];
  for (const row of services) {
    const raw = String(row.service || "");
    if (!raw) continue;
    const api = toApiService(raw);
    if (!weights.byService.has(api)) continue;
    fromNames.push(raw);
    toNames.push(api);
  }
  if (!fromNames.length) return [];

  const rows = await chSelect<{ hour: string; api_service: string; region: string; cost: string }>(
    `SELECT toStartOfHour(timestamp) AS hour,
            transform(service, {fromNames:Array(String)}, {toNames:Array(String)}, service) AS api_service,
            region,
            sum(cost_usd) AS cost
     FROM eventscale.resource_cost
     WHERE timestamp >= {from:String} AND timestamp < {to:String}
       AND service IN {fromNames:Array(String)}
     GROUP BY hour, api_service, region`,
    { from, to, fromNames, toNames }
  );

  const wanted = (q.customer || "").trim().toLowerCase();
  const byCustomer = new Map<string, Map<string, number>>();
  const sharesCache = new Map<string, Map<string, number> | null>();

  const add = (customer: string, hour: string, cost: number) => {
    if (wanted && customer !== wanted) return;
    let hours = byCustomer.get(customer);
    if (!hours) {
      hours = new Map();
      byCustomer.set(customer, hours);
    }
    hours.set(hour, (hours.get(hour) || 0) + cost);
  };

  for (const row of rows) {
    const cost = Number(row.cost) || 0;
    if (cost === 0) continue;
    const apiService = String(row.api_service || "");
    const region = String(row.region || "");
    const cacheKey = `${apiService}|${region}`;
    let shares = sharesCache.get(cacheKey);
    if (shares === undefined) {
      shares = lookupShare(weights.byServiceRegion, weights.byService, apiService, region);
      sharesCache.set(cacheKey, shares);
    }
    if (!shares) {
      add(UNMAPPED.toLowerCase(), row.hour, cost);
      continue;
    }
    for (const [customer, frac] of shares) add(customer, row.hour, cost * frac);
  }

  const out: CustomerHourCostRow[] = [];
  for (const [customer, hours] of byCustomer) {
    for (const [hour, cost] of hours) {
      if (cost > 0) out.push({ hour, customer, cost });
    }
  }
  return out;
}

/** Fold an attributed series by one of its dimensions, largest share first. */
export function aggregateAttributed(
  rows: AttributedHourRow[],
  dimension: "customer" | "service" | "region",
  limit?: number
): Array<{ key: string; cost: number }> {
  const totals = new Map<string, number>();
  for (const r of rows) {
    const k = r[dimension];
    totals.set(k, (totals.get(k) || 0) + r.cost);
  }
  const out = Array.from(totals.entries())
    .map(([key, cost]) => ({ key, cost }))
    .sort((a, b) => b.cost - a.cost);
  return limit ? out.slice(0, limit) : out;
}

export interface AccountHourRow {
  hour: string;
  cost: number;
}

/**
 * Account-wide hourly ledger totals for [fromMs, toMs): one number per hour,
 * summed across every service, region and customer. This is exactly what the
 * Cost Explorer's default "All customers" view shows, which makes it the
 * reconcile target for the planned-event costing.
 */
export async function hourlyAccountCost(fromMs: number, toMs: number): Promise<AccountHourRow[]> {
  const rows = await chSelect<{ hour: string; cost: string }>(
    `SELECT toStartOfHour(timestamp) AS hour, sum(cost_usd) AS cost
     FROM eventscale.resource_cost
     WHERE timestamp >= {from:String} AND timestamp < {to:String}
     GROUP BY hour
     ORDER BY hour`,
    { from: chTime(fromMs), to: chTime(toMs) }
  );
  return rows.map((r) => ({ hour: r.hour, cost: Number(r.cost) || 0 }));
}

/**
 * Region-scoped hourly ledger totals for [fromMs, toMs).
 * Used for region-specific event baseline and window cost — a Sony event in
 * ap-south-1 should not be measured against a baseline that includes
 * us-east-1 and eu-west-1 spend, which would dilute the incremental signal.
 */
export async function hourlyRegionalCost(region: string, fromMs: number, toMs: number): Promise<AccountHourRow[]> {
  const rows = await chSelect<{ hour: string; cost: string }>(
    `SELECT toStartOfHour(timestamp) AS hour, sum(cost_usd) AS cost
     FROM eventscale.resource_cost
     WHERE region = {region:String} AND timestamp >= {from:String} AND timestamp < {to:String}
     GROUP BY hour
     ORDER BY hour`,
    { region, from: chTime(fromMs), to: chTime(toMs) }
  );
  return rows.map((r) => ({ hour: r.hour, cost: Number(r.cost) || 0 }));
}

export function chTime(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

export function chTimeToMs(ch: string): number {
  return new Date(ch.replace(" ", "T") + "Z").getTime();
}

export function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}
