// Capacity planning: forecast fleet utilization/headroom from real asset
// utilization (resource_cost + metadata), overlay expected traffic from
// Google Calendar planned events, then generate scale plans for at-risk assets.

import { listAssetsCost } from "@/lib/assets-cost";
import { listPlannedEvents } from "@/lib/calendar";
import { isMockEnabled } from "@/lib/mock-mode";

export interface ScalePlan {
  assetKey: string;
  name: string;
  service: string;
  region: string;
  provider: string;
  currentUtilization: number;
  peakUtilization: number;
  headroom: number;
  eventLoad: number;
  action: "scale-out" | "resize-up" | "add-replica" | "right-size";
  detail: string;
  drivingEvents: string[];
  hasTelemetry: boolean;
  currentCost: number;
  projectedCost: number;
  estImpact: number;
  risk: "warning" | "critical";
}

export interface CapacityFleet {
  summary: {
    avgUtilization: number;
    avgHeadroom: number;
    assets: number;
    atRisk: number;
    critical: number;
    projectedPeak: number;
    forecast30d: number;
    currentCost: number;
    projectedCost: number;
  };
  forecast: Array<{ time: string; utilization: number; headroom: number; peak?: number }>;
  byService: Array<{ key: string; avgUtilization: number; atRisk: number; count: number }>;
  assets: Array<{
    key: string;
    name: string;
    service: string;
    region: string;
    provider: string;
    utilization: number;
    headroom: number;
    peak30d: number;
    cost30d: number;
    risk: "healthy" | "warning" | "critical";
    events: string[];
  }>;
  plans: ScalePlan[];
  events: Array<{ summary: string; customer: string; region: string; startsAt: string; expectedTraffic: number }>;
}

// Service families decide how hard a traffic event pushes utilization.
const SPIKE_WEIGHT: Record<string, number> = {
  AmazonElasticLoadBalancing: 60,
  "Cloud Load Balancing": 60,
  AmazonCloudFront: 55,
  AmazonECS: 45,
  "GKE Cluster": 42,
  AmazonEC2: 40,
  "Compute Engine": 38,
  AWSLambda: 30,
  "Cloud Functions": 28,
  AmazonRDS: 32,
  "Cloud SQL": 30,
  AmazonDynamoDB: 34,
  BigQuery: 36,
  AmazonS3: 6,
  "Cloud Storage": 5,
  AmazonEBS: 4,
};

const RESIZE_DETAIL: Record<string, string> = {
  AmazonEC2: "Move fleet to the next instance family size to absorb the projected peak without CPU saturation.",
  "Compute Engine": "Switch to a larger machine type ahead of the event window to keep CPU below the 85% ceiling.",
  "GKE Cluster": "Enable cluster autoscaling with a max node cap for the event window.",
  AmazonECS: "Raise the task desired count and add an extra capacity provider during the event.",
  AmazonRDS: "Add a read replica and point read traffic at it during the event window.",
  "Cloud SQL": "Enable high availability read replica ahead of the planned spike.",
  AmazonDynamoDB: "Provision extra WCU/RCU capacity 24h before the event to avoid throttling.",
  BigQuery: "Reserve additional slots for the analytics burst during the event.",
  AmazonElasticLoadBalancing: "Pre-warm the load balancer and add target instances before the event.",
  "Cloud Load Balancing": "Pre-warm the forwarding rule and add backends before the event.",
  AmazonCloudFront: "Raise per-distribution traffic limits and enable origin shield.",
  AWSLambda: "Increase reserved concurrency to avoid cold-start throttling at peak.",
  "Cloud Functions": "Raise the max instances limit for the burst window.",
  AmazonS3: "No capacity action — storage scales automatically; expect elevated egress cost.",
  "Cloud Storage": "No capacity action — storage scales automatically; expect elevated egress cost.",
  AmazonEBS: "Ensure IOPS provisioned IOPS covers the projected peak.",
};

const spikeWeight = (service: string): number => SPIKE_WEIGHT[service] ?? 20;

export async function capacityFleet(): Promise<CapacityFleet> {
  const data = await listAssetsCost();
  const planned = await listPlannedEvents();
  const events = planned.filter((e) => e.status === "upcoming" || e.status === "active");

  // Deduplicate assets by unique accountId::resourceId key
  const uniqueAssetsMap = new Map<string, (typeof data.assets)[0]>();
  for (const a of data.assets) {
    const k = a.accountId + "::" + a.resourceId;
    if (!uniqueAssetsMap.has(k)) {
      uniqueAssetsMap.set(k, a);
    }
  }
  const assetList = Array.from(uniqueAssetsMap.values());

  // Per-asset event load: worst single event in the region, not cumulative sum.
  // Events happen on different days — adding them all would overstate the peak
  // as if every event ran simultaneously, hitting 100% even at 3% base util.
  const assetEvents = new Map<string, string[]>();
  const assetTraffic = new Map<string, number>();
  for (const ev of events) {
    for (const a of assetList) {
      if (a.region !== ev.region) continue;
      const key = a.accountId + "::" + a.resourceId;
      const load = (ev.expectedTraffic / 1000000) * spikeWeight(a.service);
      assetTraffic.set(key, Math.max(assetTraffic.get(key) || 0, load));
      const list = assetEvents.get(key) || [];
      if (!list.includes(ev.summary)) list.push(ev.summary);
      assetEvents.set(key, list);
    }
  }

  const days = 30;
  const fleetForecast: Array<{ time: string; utilization: number; headroom: number; peak?: number }> = [];
  const now = Date.now();

  const assets: CapacityFleet["assets"] = assetList.map((a) => {
    const key = a.accountId + "::" + a.resourceId;
    const eventLoad = assetTraffic.get(key) || 0;
    const growth = isMockEnabled() ? 2 : 0;
    const peak30d = Math.min(100, a.utilization + eventLoad + growth * (days / 30));
    const risk: "healthy" | "warning" | "critical" = peak30d >= 90 ? "critical" : peak30d >= 78 ? "warning" : "healthy";
    return {
      key,
      name: a.name,
      service: a.service,
      region: a.region,
      provider: a.provider,
      utilization: a.utilization,
      headroom: Math.max(0, 100 - peak30d),
      peak30d: round1(peak30d),
      cost30d: a.cost30d,
      risk,
      events: assetEvents.get(key) || [],
    };
  });

  // Fleet forecast curve: weighted average utilization with event-day peaks.
  for (let d = 0; d < days; d++) {
    const t = new Date(now + d * 86400000);
    const dayEvents = events.filter((e) => Math.abs(new Date(e.startsAt).getTime() - t.getTime()) < 86400000);
    let sum = 0;
    let count = 0;
    for (const a of data.assets) {
      const base = a.utilization + (isMockEnabled() ? 2 : 0) * (d / 30);
      const peakLoad = dayEvents.reduce((acc, ev) => acc + (ev.region === a.region ? (ev.expectedTraffic / 1000000) * spikeWeight(a.service) : 0), 0);
      sum += Math.min(100, base + peakLoad);
      count += 1;
    }
    const utilization = round1(sum / Math.max(1, count));
    fleetForecast.push({ time: t.toISOString(), utilization, headroom: round1(100 - utilization) });
  }
  // Mark the projected peak day.
  const peakIdx = fleetForecast.reduce((bi, f, i) => (f.utilization > (fleetForecast[bi]?.utilization || 0) ? i : bi), 0);
  if (fleetForecast[peakIdx]) fleetForecast[peakIdx].peak = fleetForecast[peakIdx].utilization;

  const atRisk = assets.filter((a) => a.risk !== "healthy");
  const critical = assets.filter((a) => a.risk === "critical");

  // Scale plans for at-risk assets.
  const plans: ScalePlan[] = atRisk.map((a) => {
    const rndPick = a.risk === "critical" ? "scale-out" : a.service.includes("RDS") || a.service.includes("SQL") || a.service.includes("Dynamo") ? "add-replica" : "resize-up";
    const projectedCost = round1(a.cost30d * (1 + (a.peak30d - a.utilization) / 100) * 1.08);
    const currentCost = round1(a.cost30d);
    return {
      assetKey: a.key,
      name: a.name,
      service: a.service,
      region: a.region,
      provider: a.provider,
      currentUtilization: a.utilization,
      peakUtilization: a.peak30d,
      headroom: a.headroom,
      eventLoad: round1(assetTraffic.get(a.key) || 0),
      action: rndPick as ScalePlan["action"],
      detail: RESIZE_DETAIL[a.service] || "Increase capacity ahead of the scheduled traffic window.",
      drivingEvents: a.events,
      hasTelemetry: a.utilization > 0 || a.cost30d > 0,
      currentCost,
      projectedCost,
      estImpact: round1(projectedCost - currentCost),
      risk: a.risk as "warning" | "critical",
    };
  });

  const currentCost = round1(assets.reduce((a, x) => a + x.cost30d, 0));
  const projectedCost = round1(plans.reduce((a, p) => a + p.projectedCost, currentCost));

  const byServiceMap = new Map<string, { sum: number; atRisk: number; count: number }>();
  for (const a of assets) {
    const cur = byServiceMap.get(a.service) || { sum: 0, atRisk: 0, count: 0 };
    cur.sum += a.utilization;
    cur.count += 1;
    if (a.risk !== "healthy") cur.atRisk += 1;
    byServiceMap.set(a.service, cur);
  }
  const byService = Array.from(byServiceMap.entries())
    .map(([key, v]) => ({ key, avgUtilization: round1(v.sum / Math.max(1, v.count)), atRisk: v.atRisk, count: v.count }))
    .sort((a, b) => b.avgUtilization - a.avgUtilization);

  return {
    summary: {
      avgUtilization: round1(assets.reduce((a, x) => a + x.utilization, 0) / Math.max(1, assets.length)),
      avgHeadroom: round1(assets.reduce((a, x) => a + x.headroom, 0) / Math.max(1, assets.length)),
      assets: assets.length,
      atRisk: atRisk.length,
      critical: critical.length,
      projectedPeak: fleetForecast.reduce((a, f) => Math.max(a, f.utilization), 0),
      forecast30d: fleetForecast[fleetForecast.length - 1]?.utilization || 0,
      currentCost,
      projectedCost,
    },
    forecast: fleetForecast,
    byService,
    assets: assets.sort((a, b) => b.peak30d - a.peak30d),
    plans: plans.sort((a, b) => b.peakUtilization - a.peakUtilization),
    events: events.map((e) => ({ summary: e.summary, customer: e.customer, region: e.region, startsAt: e.startsAt, expectedTraffic: e.expectedTraffic })),
  };
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}
