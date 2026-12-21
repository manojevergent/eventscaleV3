// 3-Level Hierarchical Cost Drill-down:
// Level 1: Region -> Level 2: Customer -> Level 3: Cost by Hour
// Driven by real AWS Cost Explorer records in eventscale.resource_cost joined with
// eventscale.infra_assets, customer_asset_links, and customers.

import { clickhouse } from "@/lib/clickhouse";
import {
  type DrillLevel,
  type RegionSummary,
  type CustomerInRegionSummary,
  type HourlyRow,
  type RegionDrilldownPayload,
  REGION_NAMES,
  COLOR_PALETTE,
  getRegionLabel,
  normalizeAwsService,
} from "@/lib/region-constants";

export type {
  DrillLevel,
  RegionSummary,
  CustomerInRegionSummary,
  HourlyRow,
  RegionDrilldownPayload,
};

export {
  REGION_NAMES,
  COLOR_PALETTE,
  getRegionLabel,
  normalizeAwsService,
};

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function esc(s: string): string {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\u0000/g, "");
}

// ---------------------------------------------------------------------------
// Helper: Load Customer Asset Weights by Region & Service
// ---------------------------------------------------------------------------
interface CustomerAssetWeight {
  region: string;
  service: string;
  normService: string;
  customerName: string;
  customerId: string;
  assetCount: number;
  weight: number;
}

async function loadCustomerAssetWeights(filterRegion?: string): Promise<CustomerAssetWeight[]> {
  try {
    const whereRegion = filterRegion ? `WHERE a.region = '${esc(filterRegion)}'` : "";
    const res = await clickhouse.query({
      query: `SELECT 
          a.region AS region,
          a.service AS service,
          if(c.name != '', c.name, 'Platform / Shared') AS customer_name,
          if(c.id != '', c.id, 'platform') AS customer_id,
          count(DISTINCT a.id) AS asset_count,
          sum(a.est_monthly_cost * l.share) AS weight
        FROM eventscale.infra_assets a FINAL
        LEFT JOIN eventscale.customer_asset_links l FINAL ON a.id = l.asset_id AND l.unlinked = 0
        LEFT JOIN eventscale.customers c FINAL ON l.customer_id = c.id
        ${whereRegion}
        GROUP BY a.region, a.service, customer_name, customer_id`,
      format: "JSONEachRow",
    });
    const rows = (await res.json()) as Array<{
      region: string;
      service: string;
      customer_name: string;
      customer_id: string;
      asset_count: string;
      weight: string;
    }>;
    return rows.map((r) => ({
      region: r.region,
      service: r.service,
      normService: normalizeAwsService(r.service),
      customerName: r.customer_name,
      customerId: r.customer_id,
      assetCount: Number(r.asset_count) || 0,
      weight: Math.max(0.1, Number(r.weight) || 0),
    }));
  } catch (err) {
    console.error("[drilldown] loadCustomerAssetWeights failed:", err);
    return [];
  }
}

// ---------------------------------------------------------------------------
// Level 1: Region Level
// ---------------------------------------------------------------------------
export async function getRegionLevelDrilldown(
  days = 30,
  from?: string,
  to?: string,
  granularity: "hourly" | "daily" | "auto" = "auto"
): Promise<RegionDrilldownPayload> {
  const dateClause = from && to
    ? `timestamp >= '${esc(from)}' AND timestamp <= '${esc(to)}'`
    : `timestamp >= now() - INTERVAL ${Math.max(1, days)} DAY`;

  // 1. Regional Cost Aggregates
  const costRes = await clickhouse.query({
    query: `SELECT 
        region,
        sum(cost_usd) AS total_cost,
        count(DISTINCT service) AS service_count,
        min(timestamp) AS min_ts,
        max(timestamp) AS max_ts
      FROM eventscale.resource_cost
      WHERE ${dateClause}
      GROUP BY region
      ORDER BY total_cost DESC`,
    format: "JSONEachRow",
  });
  const costRows = (await costRes.json()) as Array<{
    region: string;
    total_cost: string;
    service_count: string;
    min_ts: string;
    max_ts: string;
  }>;

  // 2. Regional Timeseries (hourly or daily per explicit granularity; auto =
  //    hourly for short windows, daily otherwise)
  const isHourly = granularity === "hourly" || (granularity !== "daily" && days <= 14);
  const timeGroup = isHourly ? "toStartOfHour(timestamp)" : "toStartOfDay(timestamp)";
  const tsRes = await clickhouse.query({
    query: `SELECT 
        ${timeGroup} AS bucket_time,
        region,
        sum(cost_usd) AS cost
      FROM eventscale.resource_cost
      WHERE ${dateClause}
      GROUP BY bucket_time, region
      ORDER BY bucket_time ASC`,
    format: "JSONEachRow",
  });
  const tsRows = (await tsRes.json()) as Array<{ bucket_time: string; region: string; cost: string }>;

  // 3. Customer & Asset mappings per Region
  const weights = await loadCustomerAssetWeights();
  const regionWeights = new Map<string, { customers: Set<string>; assets: number; topCustomer: string; maxWeight: number }>();
  for (const w of weights) {
    let r = regionWeights.get(w.region);
    if (!r) {
      r = { customers: new Set(), assets: 0, topCustomer: "Platform", maxWeight: 0 };
      regionWeights.set(w.region, r);
    }
    if (w.customerName !== "Platform / Shared") {
      r.customers.add(w.customerName);
    }
    r.assets += w.assetCount;
    if (w.customerName !== "Platform / Shared" && w.weight > r.maxWeight) {
      r.maxWeight = w.weight;
      r.topCustomer = w.customerName;
    }
  }

  // 4. Regional Service Breakdown
  const svcRes = await clickhouse.query({
    query: `SELECT 
        region,
        service,
        sum(cost_usd) AS cost
      FROM eventscale.resource_cost
      WHERE ${dateClause}
      GROUP BY region, service
      ORDER BY cost DESC`,
    format: "JSONEachRow",
  });
  const svcRows = (await svcRes.json()) as Array<{ region: string; service: string; cost: string }>;
  const regionSvcs = new Map<string, Array<{ service: string; cost: number }>>();
  for (const s of svcRows) {
    let list = regionSvcs.get(s.region);
    if (!list) {
      list = [];
      regionSvcs.set(s.region, list);
    }
    list.push({ service: s.service, cost: Number(s.cost) || 0 });
  }

  const grandTotal = costRows.reduce((sum, r) => sum + Math.max(0, Number(r.total_cost) || 0), 0);
  const hoursSpan = Math.max(1, days * 24);

  const regionsTable: RegionSummary[] = costRows
    .filter((r) => Number(r.total_cost) > 0)
    .map((r) => {
      const cost = round2(Number(r.total_cost) || 0);
      const sharePct = grandTotal > 0 ? round2((cost / grandTotal) * 100) : 0;
      const meta = regionWeights.get(r.region);
      const svcs = (regionSvcs.get(r.region) || []).slice(0, 5).map((s) => ({
        service: s.service,
        cost: round2(s.cost),
        sharePct: cost > 0 ? round2((s.cost / cost) * 100) : 0,
      }));

      return {
        region: r.region,
        regionName: getRegionLabel(r.region),
        provider: "aws",
        totalCost: cost,
        sharePct,
        customerCount: meta?.customers.size || 0,
        assetCount: meta?.assets || 0,
        topCustomer: meta?.topCustomer || "Platform",
        hourlyAvg: round2(cost / hoursSpan),
        trendPct: 0,
        topServices: svcs,
      };
    });

  // Pivot timeseries
  const timeBuckets = new Map<string, Record<string, number>>();
  const topRegions = regionsTable.slice(0, 8).map((r) => r.region);
  const seriesKeys = topRegions.map((reg, idx) => ({
    key: reg,
    label: getRegionLabel(reg),
    color: COLOR_PALETTE[idx % COLOR_PALETTE.length],
    totalCost: regionsTable.find((r) => r.region === reg)?.totalCost || 0,
  }));

  for (const row of tsRows) {
    const timeKey = row.bucket_time.slice(0, 19).replace("T", " ");
    let point = timeBuckets.get(timeKey);
    if (!point) {
      point = { total: 0 };
      timeBuckets.set(timeKey, point);
    }
    const cost = Math.max(0, Number(row.cost) || 0);
    point.total = (point.total || 0) + cost;
    if (topRegions.includes(row.region)) {
      point[row.region] = (point[row.region] || 0) + cost;
    } else {
      point["other"] = (point["other"] || 0) + cost;
    }
  }

  if (regionsTable.length > topRegions.length) {
    seriesKeys.push({
      key: "other",
      label: "Other Regions",
      color: "#94a3b8",
      totalCost: regionsTable.slice(topRegions.length).reduce((s, r) => s + r.totalCost, 0),
    });
  }

  const timeseries = Array.from(timeBuckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([time, values]) => {
      const out: Record<string, string | number> = { time, total: round2(values.total || 0) };
      for (const k of Object.keys(values)) {
        if (k !== "total") out[k] = round2(values[k]);
      }
      return out as { time: string; total: number; [key: string]: string | number };
    });

  let peakHourly = 0;
  let peakTs = "";
  for (const pt of timeseries) {
    if (pt.total > peakHourly) {
      peakHourly = pt.total;
      peakTs = pt.time;
    }
  }

  const totalAssets = Array.from(regionWeights.values()).reduce((sum, r) => sum + r.assets, 0);
  const allUniqueCustomers = new Set<string>();
  for (const r of regionWeights.values()) {
    r.customers.forEach((c) => allUniqueCustomers.add(c));
  }

  return {
    level: "region",
    days,
    granularity: isHourly ? "hourly" : "daily",
    from: costRows[0]?.min_ts || "",
    to: costRows[0]?.max_ts || "",
    summary: {
      totalSpend: round2(grandTotal),
      activeRegions: regionsTable.length,
      activeCustomers: allUniqueCustomers.size,
      activeAssets: totalAssets,
      hourlyAvg: round2(grandTotal / hoursSpan),
      peakHourlyCost: round2(peakHourly),
      peakTimestamp: peakTs,
    },
    timeseries,
    seriesKeys,
    regionsTable,
  };
}

// ---------------------------------------------------------------------------
// Level 2: Customer Level (within a Selected Region)
// ---------------------------------------------------------------------------
export async function getCustomerLevelDrilldown(
  region: string,
  days = 30,
  from?: string,
  to?: string,
  granularity: "hourly" | "daily" | "auto" = "auto"
): Promise<RegionDrilldownPayload> {
  const dateClause = from && to
    ? `timestamp >= '${esc(from)}' AND timestamp <= '${esc(to)}'`
    : `timestamp >= now() - INTERVAL ${Math.max(1, days)} DAY`;
  const isHourly = granularity === "hourly" || (granularity !== "daily" && days <= 14);

  // 1. Total Cost for this Region from AWS Cost Explorer
  const regCostRes = await clickhouse.query({
    query: `SELECT 
        sum(cost_usd) AS total_cost,
        min(timestamp) AS min_ts,
        max(timestamp) AS max_ts
      FROM eventscale.resource_cost
      WHERE region = '${esc(region)}' AND ${dateClause}`,
    format: "JSONEachRow",
  });
  const regCostRows = (await regCostRes.json()) as Array<{ total_cost: string; min_ts: string; max_ts: string }>;
  const regionTotalSpend = Math.max(0, Number(regCostRows[0]?.total_cost) || 0);

  // 2. Cost per Service in this Region
  const svcCostRes = await clickhouse.query({
    query: `SELECT 
        service,
        sum(cost_usd) AS cost
      FROM eventscale.resource_cost
      WHERE region = '${esc(region)}' AND ${dateClause}
      GROUP BY service
      ORDER BY cost DESC`,
    format: "JSONEachRow",
  });
  const svcCostRows = (await svcCostRes.json()) as Array<{ service: string; cost: string }>;
  const regionServiceCosts = new Map(svcCostRows.map((s) => [s.service, Number(s.cost) || 0]));

  // 3. Load customer asset mappings in this region
  const weights = await loadCustomerAssetWeights(region);
  const serviceCustomerWeights = new Map<string, Map<string, { weight: number; count: number; id: string }>>();
  const customerAssets = new Map<string, { count: number; id: string; services: Map<string, number> }>();

  for (const w of weights) {
    const norm = w.normService;
    let svcMap = serviceCustomerWeights.get(norm);
    if (!svcMap) {
      svcMap = new Map();
      serviceCustomerWeights.set(norm, svcMap);
    }
    const cur = svcMap.get(w.customerName) || { weight: 0, count: 0, id: w.customerId };
    cur.weight += w.weight;
    cur.count += w.assetCount;
    svcMap.set(w.customerName, cur);

    let cust = customerAssets.get(w.customerName);
    if (!cust) {
      cust = { count: 0, id: w.customerId, services: new Map() };
      customerAssets.set(w.customerName, cust);
    }
    cust.count += w.assetCount;
    cust.services.set(norm, (cust.services.get(norm) || 0) + w.weight);
  }

  // 4. Attribute service costs to customers in this region
  const customerTotalCost = new Map<string, number>();
  const customerServiceCost = new Map<string, Map<string, number>>();

  for (const [svcName, svcCost] of regionServiceCosts.entries()) {
    if (svcCost <= 0) continue;
    const norm = normalizeAwsService(svcName);
    const svcMap = serviceCustomerWeights.get(norm);

    if (svcMap && svcMap.size > 0) {
      const totalSvcWeight = Array.from(svcMap.values()).reduce((sum, v) => sum + v.weight, 0);
      for (const [custName, info] of svcMap.entries()) {
        const share = totalSvcWeight > 0 ? info.weight / totalSvcWeight : 0;
        const attributed = svcCost * share;
        customerTotalCost.set(custName, (customerTotalCost.get(custName) || 0) + attributed);

        let cSvc = customerServiceCost.get(custName);
        if (!cSvc) {
          cSvc = new Map();
          customerServiceCost.set(custName, cSvc);
        }
        cSvc.set(svcName, (cSvc.get(svcName) || 0) + attributed);
      }
    } else {
      // Unmapped service goes to Platform / Shared
      const platformKey = "Platform / Shared";
      customerTotalCost.set(platformKey, (customerTotalCost.get(platformKey) || 0) + svcCost);
      let cSvc = customerServiceCost.get(platformKey);
      if (!cSvc) {
        cSvc = new Map();
        customerServiceCost.set(platformKey, cSvc);
      }
      cSvc.set(svcName, (cSvc.get(svcName) || 0) + svcCost);
    }
  }

  // Ensure total sum equals 100.0% of regionTotalSpend
  const hoursSpan = Math.max(1, days * 24);
  const customersTable: CustomerInRegionSummary[] = Array.from(customerTotalCost.entries())
    .map(([customer, cost]) => {
      const c = round2(cost);
      const sharePct = regionTotalSpend > 0 ? round2((c / regionTotalSpend) * 100) : 0;
      const assetMeta = customerAssets.get(customer);
      const svcMap = customerServiceCost.get(customer) || new Map();
      const topServices = Array.from(svcMap.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([service, sc]) => ({
          service,
          cost: round2(sc),
          sharePct: c > 0 ? round2((sc / c) * 100) : 0,
        }));

      return {
        customer,
        customerId: assetMeta?.id || (customer === "Platform / Shared" ? "platform" : "cus_" + customer.toLowerCase().replace(/[^a-z0-9]/g, "")),
        region,
        regionName: getRegionLabel(region),
        totalCost: c,
        sharePct,
        assetCount: assetMeta?.count || 0,
        hourlyAvg: round2(c / hoursSpan),
        trendPct: 0,
        topServices,
      };
    })
    .sort((a, b) => b.totalCost - a.totalCost);

  // 5. Timeseries per customer in this region
  const timeGroup = isHourly ? "toStartOfHour(timestamp)" : "toStartOfDay(timestamp)";
  const tsRes = await clickhouse.query({
    query: `SELECT 
        ${timeGroup} AS bucket_time,
        service,
        sum(cost_usd) AS cost
      FROM eventscale.resource_cost
      WHERE region = '${esc(region)}' AND ${dateClause}
      GROUP BY bucket_time, service
      ORDER BY bucket_time ASC`,
    format: "JSONEachRow",
  });
  const tsRows = (await tsRes.json()) as Array<{ bucket_time: string; service: string; cost: string }>;

  const topCustomers = customersTable.slice(0, 8).map((c) => c.customer);
  const seriesKeys = topCustomers.map((cust, idx) => ({
    key: cust,
    label: cust,
    color: COLOR_PALETTE[idx % COLOR_PALETTE.length],
    totalCost: customersTable.find((c) => c.customer === cust)?.totalCost || 0,
  }));

  const timeBuckets = new Map<string, Record<string, number>>();
  for (const row of tsRows) {
    const timeKey = row.bucket_time.slice(0, 19).replace("T", " ");
    let point = timeBuckets.get(timeKey);
    if (!point) {
      point = { total: 0 };
      timeBuckets.set(timeKey, point);
    }
    const svcCost = Math.max(0, Number(row.cost) || 0);
    point.total = (point.total || 0) + svcCost;

    const norm = normalizeAwsService(row.service);
    const svcMap = serviceCustomerWeights.get(norm);
    if (svcMap && svcMap.size > 0) {
      const totW = Array.from(svcMap.values()).reduce((sum, v) => sum + v.weight, 0);
      for (const [custName, info] of svcMap.entries()) {
        const share = totW > 0 ? info.weight / totW : 0;
        const custCost = svcCost * share;
        if (topCustomers.includes(custName)) {
          point[custName] = (point[custName] || 0) + custCost;
        } else {
          point["other"] = (point["other"] || 0) + custCost;
        }
      }
    } else {
      const platformKey = "Platform / Shared";
      if (topCustomers.includes(platformKey)) {
        point[platformKey] = (point[platformKey] || 0) + svcCost;
      } else {
        point["other"] = (point["other"] || 0) + svcCost;
      }
    }
  }

  if (customersTable.length > topCustomers.length) {
    seriesKeys.push({
      key: "other",
      label: "Other Customers",
      color: "#94a3b8",
      totalCost: customersTable.slice(topCustomers.length).reduce((s, c) => s + c.totalCost, 0),
    });
  }

  const timeseries = Array.from(timeBuckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([time, values]) => {
      const out: Record<string, string | number> = { time, total: round2(values.total || 0) };
      for (const k of Object.keys(values)) {
        if (k !== "total") out[k] = round2(values[k]);
      }
      return out as { time: string; total: number; [key: string]: string | number };
    });

  let peakHourly = 0;
  let peakTs = "";
  for (const pt of timeseries) {
    if (pt.total > peakHourly) {
      peakHourly = pt.total;
      peakTs = pt.time;
    }
  }

  const totalAssets = customersTable.reduce((sum, c) => sum + c.assetCount, 0);

  // 6. Asset legend for this region: per-ASG fleet summary with a scaled
  //    up/down indicator computed from cost trend (first half vs second half
  //    of the window per service).
  const halfSplit = `AND timestamp < '${from && to ? esc(from) : "now()"}' + INTERVAL ${Math.max(1, Math.floor(days / 2))} DAY`;
  const assetLegend = await loadRegionAssetLegend(region, dateClause, days, from, to);

  return {
    level: "customer",
    selectedRegion: region,
    days,
    granularity: isHourly ? "hourly" : "daily",
    from: regCostRows[0]?.min_ts || "",
    to: regCostRows[0]?.max_ts || "",
    summary: {
      totalSpend: round2(regionTotalSpend),
      activeRegions: 1,
      activeCustomers: customersTable.filter((c) => c.customer !== "Platform / Shared").length,
      activeAssets: totalAssets,
      hourlyAvg: round2(regionTotalSpend / hoursSpan),
      peakHourlyCost: round2(peakHourly),
      peakTimestamp: peakTs,
    },
    timeseries,
    seriesKeys,
    customersTable,
    assetLegend,
  };
}

// ---------------------------------------------------------------------------
// Asset legend: per-ASG fleet in a region with scaled up/down trend badges
// ---------------------------------------------------------------------------
export interface AssetLegendRow {
  asgName: string;
  customer: string;
  service: string;
  region: string;
  instanceCount: number;
  instanceTypes: string[];
  monthlySpend: number;
  trendPct: number; // cost growth: second half vs first half of the window
  scaled: "up" | "down" | "steady";
}

async function loadRegionAssetLegend(
  region: string,
  dateClause: string,
  days: number,
  from?: string,
  to?: string
): Promise<AssetLegendRow[]> {
  try {
    // Per-ASG fleet inventory
    const assetRes = await clickhouse.query({
      query: `SELECT 
          a.name AS asg_name,
          if(c.name != '', c.name, 'Platform / Shared') AS customer,
          a.service AS service,
          count() AS instance_count,
          groupUniqArray(a.resource_type) AS instance_types,
          sum(a.est_monthly_cost * l.share) AS monthly_spend
        FROM eventscale.infra_assets a FINAL
        LEFT JOIN eventscale.customer_asset_links l FINAL ON a.id = l.asset_id AND l.unlinked = 0
        LEFT JOIN eventscale.customers c FINAL ON l.customer_id = c.id
        WHERE a.region = '${esc(region)}'
        GROUP BY asg_name, customer, service
        ORDER BY monthly_spend DESC
        LIMIT 40`,
      format: "JSONEachRow",
    });
    const assetRows = (await assetRes.json()) as Array<{
      asg_name: string;
      customer: string;
      service: string;
      instance_count: string;
      instance_types: string[];
      monthly_spend: string;
    }>;

    if (!assetRows.length) return [];

    // Cost trend per service: second half vs first half of the window. Only
    // compares halves that actually contain data (Cost Explorer lags a few
    // days, so the trailing half of a window ending "now" may be empty — that
    // must read as "no trend info", not a -100% collapse).
    const midMs = from && to
      ? new Date(from).getTime() + Math.max(1, (new Date(to).getTime() - new Date(from).getTime()) / 2)
      : Date.now() - Math.max(1, days / 2) * 86400000;
    const midCh = new Date(midMs).toISOString().slice(0, 19).replace("T", " ");
    const trendRes = await clickhouse.query({
      query: `SELECT 
          service,
          sumIf(cost_usd, timestamp < '${midCh}') AS first_half,
          sumIf(cost_usd, timestamp >= '${midCh}') AS second_half,
          countIf(DISTINCT toDate(timestamp), timestamp < '${midCh}') AS first_days,
          countIf(DISTINCT toDate(timestamp), timestamp >= '${midCh}') AS second_days
        FROM eventscale.resource_cost
        WHERE region = '${esc(region)}' AND ${dateClause}
        GROUP BY service`,
      format: "JSONEachRow",
    });
    const trendRows = (await trendRes.json()) as Array<{
      service: string;
      first_half: string;
      second_half: string;
      first_days: string;
      second_days: string;
    }>;
    const trendByService = new Map<string, number>();
    for (const t of trendRows) {
      const first = Number(t.first_half) || 0;
      const second = Number(t.second_half) || 0;
      const firstDays = Number(t.first_days) || 0;
      const secondDays = Number(t.second_days) || 0;
      // Normalize to daily averages and require both halves to have data.
      if (firstDays > 0 && secondDays > 0 && first > 0) {
        const firstAvg = first / firstDays;
        const secondAvg = second / secondDays;
        trendByService.set(normalizeAwsService(t.service), ((secondAvg - firstAvg) / firstAvg) * 100);
      } else {
        trendByService.set(normalizeAwsService(t.service), 0);
      }
    }

    return assetRows.map((a) => {
      const trendPct = Math.round(trendByService.get(normalizeAwsService(a.service)) || 0);
      return {
        asgName: a.asg_name,
        customer: a.customer,
        service: a.service,
        region,
        instanceCount: Number(a.instance_count) || 0,
        instanceTypes: a.instance_types || [],
        monthlySpend: round2(Number(a.monthly_spend) || 0),
        trendPct,
        scaled: trendPct > 8 ? "up" : trendPct < -8 ? "down" : "steady",
      };
    });
  } catch (err) {
    console.error("[drilldown] asset legend failed:", err);
    return [];
  }
}

// ---------------------------------------------------------------------------
// Level 3: Cost by Hour (for Selected Region + Selected Customer)
// ---------------------------------------------------------------------------
export async function getHourlyLevelDrilldown(
  region: string,
  customer: string,
  days = 30,
  from?: string,
  to?: string,
  granularity: "hourly" | "daily" | "auto" = "auto"
): Promise<RegionDrilldownPayload> {
  const dateClause = from && to
    ? `timestamp >= '${esc(from)}' AND timestamp <= '${esc(to)}'`
    : `timestamp >= now() - INTERVAL ${Math.max(1, days)} DAY`;
  const isHourly = granularity === "hourly" || (granularity !== "daily" && days <= 14);
  const bucketExpr = isHourly ? "toStartOfHour(timestamp)" : "toStartOfDay(timestamp)";

  // 1. Customer Asset weights in this region
  const weights = await loadCustomerAssetWeights(region);
  const serviceCustomerWeights = new Map<string, Map<string, number>>();
  const customerServiceShares = new Map<string, number>();

  for (const w of weights) {
    const norm = w.normService;
    let svcMap = serviceCustomerWeights.get(norm);
    if (!svcMap) {
      svcMap = new Map();
      serviceCustomerWeights.set(norm, svcMap);
    }
    svcMap.set(w.customerName, (svcMap.get(w.customerName) || 0) + w.weight);
  }

  for (const [norm, svcMap] of serviceCustomerWeights.entries()) {
    const totalW = Array.from(svcMap.values()).reduce((sum, v) => sum + v, 0);
    const custW = svcMap.get(customer) || 0;
    if (totalW > 0 && custW > 0) {
      customerServiceShares.set(norm, custW / totalW);
    }
  }

  const isPlatform = customer.toLowerCase().includes("platform") || customer === "Platform / Shared";

  // 2. Fetch hourly/daily cost by service for this region
  const hourlyRes = await clickhouse.query({
    query: `SELECT 
        ${bucketExpr} AS hour_ts,
        service,
        sum(cost_usd) AS cost
      FROM eventscale.resource_cost
      WHERE region = '${esc(region)}' AND ${dateClause}
      GROUP BY hour_ts, service
      ORDER BY hour_ts DESC, cost DESC`,
    format: "JSONEachRow",
  });
  const hourlyRows = (await hourlyRes.json()) as Array<{ hour_ts: string; service: string; cost: string }>;

  // 3. Aggregate hourly data for this customer
  const hoursMap = new Map<string, { total: number; services: Map<string, number> }>();
  const topServicesMap = new Map<string, number>();

  for (const row of hourlyRows) {
    const hourKey = row.hour_ts.slice(0, 19).replace("T", " ");
    const rawCost = Math.max(0, Number(row.cost) || 0);
    const norm = normalizeAwsService(row.service);

    let share = customerServiceShares.get(norm) || 0;
    if (isPlatform && share === 0 && !serviceCustomerWeights.has(norm)) {
      share = 1.0; // Unallocated services go to platform
    }

    const custCost = rawCost * share;
    if (custCost <= 0) continue;

    let h = hoursMap.get(hourKey);
    if (!h) {
      h = { total: 0, services: new Map() };
      hoursMap.set(hourKey, h);
    }
    h.total += custCost;
    h.services.set(row.service, (h.services.get(row.service) || 0) + custCost);
    topServicesMap.set(row.service, (topServicesMap.get(row.service) || 0) + custCost);
  }

  const topServices = Array.from(topServicesMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([s]) => s);

  const seriesKeys = topServices.map((svc, idx) => ({
    key: svc,
    label: svc,
    color: COLOR_PALETTE[idx % COLOR_PALETTE.length],
    totalCost: round2(topServicesMap.get(svc) || 0),
  }));

  // Build Hourly Table and Timeseries
  const sortedHourKeys = Array.from(hoursMap.keys()).sort();
  const timeseries: RegionDrilldownPayload["timeseries"] = [];
  const hourlyTable: HourlyRow[] = [];

  let prevCost = 0;
  for (const hourKey of sortedHourKeys) {
    const h = hoursMap.get(hourKey)!;
    const pt: Record<string, string | number> = {
      time: hourKey,
      total: round2(h.total),
    };

    for (const [svc, sc] of h.services.entries()) {
      if (topServices.includes(svc)) {
        pt[svc] = round2(sc);
      } else {
        pt["other"] = round2(((pt["other"] as number) || 0) + sc);
      }
    }
    timeseries.push(pt as { time: string; total: number; [key: string]: string | number });

    const dt = new Date(hourKey.replace(" ", "T") + "Z");
    const deltaPrevPct = prevCost > 0 ? round2(((h.total - prevCost) / prevCost) * 100) : 0;
    prevCost = h.total;

    const breakdown = Array.from(h.services.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([svc, cost]) => ({
        service: svc,
        cost: round2(cost),
        sharePct: h.total > 0 ? round2((cost / h.total) * 100) : 0,
      }));

    hourlyTable.push({
      timestamp: hourKey,
      date: hourKey.slice(0, 10),
      hour: dt.getUTCHours(),
      cost: round2(h.total),
      topService: breakdown[0]?.service || "General",
      serviceBreakdown: breakdown,
      deltaPrevPct,
    });
  }

  // Reverse table so newest hours are at the top
  hourlyTable.reverse();

  const totalSpend = Array.from(hoursMap.values()).reduce((sum, h) => sum + h.total, 0);
  const hoursCount = Math.max(1, hoursMap.size);

  let peakHourly = 0;
  let peakTs = "";
  for (const pt of timeseries) {
    if (pt.total > peakHourly) {
      peakHourly = pt.total;
      peakTs = pt.time;
    }
  }

  return {
    level: "hourly",
    selectedRegion: region,
    selectedCustomer: customer,
    days,
    from: sortedHourKeys[0] || "",
    to: sortedHourKeys[sortedHourKeys.length - 1] || "",
    summary: {
      totalSpend: round2(totalSpend),
      activeRegions: 1,
      activeCustomers: 1,
      activeAssets: weights.filter((w) => w.customerName === customer).reduce((s, w) => s + w.assetCount, 0),
      hourlyAvg: round2(totalSpend / hoursCount),
      peakHourlyCost: round2(peakHourly),
      peakTimestamp: peakTs,
    },
    timeseries,
    seriesKeys,
    hourlyTable,
  };
}
