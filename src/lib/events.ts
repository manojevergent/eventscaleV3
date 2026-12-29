import { seeded } from "@/lib/mock";
import { isMockEnabled } from "@/lib/mock-mode";
import { chSelect } from "@/lib/clickhouse";
import type { EventTrafficSummary } from "@/lib/traffic-split";

export interface EventItem {
  id: string;
  customer: string;
  type: string;
  region: string;
  startedAt: string;
  endedAt?: string | null;
  /** Scheduled event window boundaries (UTC ISO), even for active/future events. */
  windowStart?: string;
  windowEnd?: string;
  status: string;
  summary: string;
  severity: "low" | "medium" | "high";
  durationMin?: number | null;
  impact: string;
  description?: string;
  /** Read/write API request summary for the event window. */
  traffic?: EventTrafficSummary | null;
}

const regions = ["us-east-1", "eu-west-1", "ap-south-1"];
const customers = ["Netflix", "Acme Corp", "Wayne Enterprises", "Globex Payments", "Umbrella Corp", "Initech"];
const types = ["deploy", "traffic-spike", "cost-anomaly", "capacity", "incident"];

const typeMeta: Record<string, { severity: EventItem["severity"]; description: string; impact: string }> = {
  deploy: { severity: "low", description: "A new version was rolled out for the service. Watch latency and error rate for the first 15 minutes.", impact: "release" },
  "traffic-spike": { severity: "medium", description: "Inbound traffic exceeded the rolling baseline by a large margin, likely from a campaign or viral event.", impact: "throughput" },
  "cost-anomaly": { severity: "high", description: "Hourly cost deviated more than 2 standard deviations from the expected pattern for this account.", impact: "spend" },
  capacity: { severity: "medium", description: "Compute or database capacity was scaled to keep up with demand; check for throttling.", impact: "capacity" },
  incident: { severity: "high", description: "An incident was declared. Elevated errors or latency affected the customer experience.", impact: "availability" },
};

const ASSET_FOR_TYPE: Record<string, string[]> = {
  deploy: ["ecs-cluster-prod", "route53-primary", "ec2-bastion-prod"],
  "traffic-spike": ["alb-prod", "lambda-checkout", "dynamodb-orders", "ec2-web-asg"],
  "cost-anomaly": ["m5.xlarge-ec2-prod", "r5.xlarge-rds-primary", "s3-analytics-bucket", "bigquery-dw"],
  capacity: ["eks-cluster-core", "rds-replica-eu", "gke-cluster-data"],
  incident: ["rds-primary-us", "ecs-service-orders", "cloudfront-dist"],
};

function minutesAgo(n: number) {
  return new Date(Date.now() - n * 60000).toISOString();
}

export function generateEvents(count = 14): EventItem[] {
  if (!isMockEnabled()) return [];
  return Array.from({ length: count }, (_, i) => {    const active = i < 3;
    const type = types[i % types.length];
    const startedMin = (i + 1) * 90 + (i % 3) * 40;
    const durationMin = active ? null : 25 + (i % 4) * 35;
    const customer = customers[i % customers.length];
    const region = regions[i % regions.length];
    return {
      id: "evt_" + (1000 + i),
      customer,
      type,
      region,
      startedAt: minutesAgo(startedMin),
      endedAt: active || !durationMin ? null : minutesAgo(startedMin - durationMin),
      status: active ? "active" : i % 2 ? "completed" : "failed",
      summary: type + " for " + customer + " in " + region,
      severity: typeMeta[type]?.severity || "medium",
      durationMin,
      impact: typeMeta[type]?.impact || "generic",
      description: typeMeta[type]?.description || "",
    };
  });
}

// ---- Real event journal (Google Calendar planned events) ----

interface CalEventRow {
  id: string;
  summary: string;
  description: string;
  customer: string;
  region: string;
  starts_at: string;
  ends_at: string;
  expected_traffic: string;
  expected_impact: string;
}

export async function listRealEvents(limit = 100): Promise<EventItem[]> {
  try {
    const rows = await chSelect<CalEventRow>(
      `SELECT e.id, e.summary, e.description,
              coalesce(nullIf(o.customer_name, ''), e.customer) AS customer,
              e.region, e.starts_at, e.ends_at, e.expected_traffic, e.expected_impact
       FROM eventscale.google_calendar_events AS e FINAL
       LEFT JOIN (
         SELECT event_id, argMax(customer_name, updated_at) AS customer_name
         FROM eventscale.calendar_event_customers
         GROUP BY event_id
       ) AS o ON e.id = o.event_id
       WHERE coalesce(nullIf(o.customer_name, ''), e.customer) != '__IGNORE__'
       ORDER BY (e.starts_at <= now() AND e.ends_at > now()) DESC,
                abs(dateDiff('second', e.starts_at, now())) ASC
       LIMIT ${Math.max(1, Math.min(500, limit))}`
    );
    const now = Date.now();
    return rows.map((r) => {
      const start = new Date(r.starts_at.replace(" ", "T") + "Z").getTime();
      const end = new Date(r.ends_at.replace(" ", "T") + "Z").getTime();
      const status = now >= start && now <= end ? "active" : now > end ? "completed" : "upcoming";
      const impact = Number(r.expected_impact) || 0;
      return {
        id: r.id,
        customer: r.customer || "unassigned",
        type: "capacity",
        region: r.region || "global",
        startedAt: new Date(start).toISOString(),
        endedAt: now >= end ? new Date(end).toISOString() : null,
        windowStart: new Date(start).toISOString(),
        windowEnd: new Date(end).toISOString(),
        status,
        summary: r.summary || "(untitled event)",
        severity: impact >= 70 ? "high" : impact >= 30 ? "medium" : "low",
        durationMin: Math.max(1, Math.round((end - start) / 60000)),
        impact: "capacity",
        description: r.description || "",
      } satisfies EventItem;
    });
  } catch (err) {
    console.error("[events] listRealEvents failed:", err);
    return [];
  }
}

export async function listEvents(): Promise<EventItem[]> {
  if (isMockEnabled()) return generateEvents();
  return listRealEvents();
}

// ---- Event cost impact model ----
// Each event gets a deterministic $ impact derived from its type, region and
// severity, then that impact is spread across the event's hours with a
// ramp/peak/decay shape so it can be sliced by region, customer, asset and hour.

export interface EventCost extends EventItem {
  asset: string;
  costImpact: number;
  hours: number;
  hourly: Array<{ hour: string; cost: number }>;
}

const REGION_WEIGHT: Record<string, number> = { "us-east-1": 1.15, "eu-west-1": 1.05, "ap-south-1": 0.8 };
const SEVERITY_WEIGHT: Record<string, number> = { high: 1.6, medium: 1.15, low: 0.85 };

export function eventCosts(events: EventItem[]): EventCost[] {
  if (!isMockEnabled()) {
    return events.map((e) => ({ ...e, asset: "", costImpact: 0, hours: 0, hourly: [] }));
  }
  return events.map((e) => {
    const rnd = seeded(e.id + ":cost");
    // Calibrated to the real resource_cost ledger scale (measured incremental
    // event cost runs tens of dollars, not hundreds). Kept as a "predicted"
    // reference that the correlation feature reconciles against actuals.
    const base = {
      "cost-anomaly": rnd.float(12, 90),
      "traffic-spike": rnd.float(4, 52),
      capacity: rnd.float(3, 30),
      incident: rnd.float(3, 60),
      deploy: rnd.float(1, 8),
    }[e.type] || rnd.float(2, 20);

    const regionW = REGION_WEIGHT[e.region] || 1;
    const severityW = SEVERITY_WEIGHT[e.severity] || 1;
    const costImpact = round2(base * regionW * severityW);

    const hours = Math.max(1, Math.min(48, Math.round((e.durationMin ?? 60) / 60)));
    const start = new Date(e.startedAt).getTime();
    const center = hours / 2;
    const width = Math.max(1, hours / 4);
    const hourly: EventCost["hourly"] = [];
    for (let h = 0; h < hours; h++) {
      const shape = Math.exp(-Math.pow((h - center) / width, 2)) + rnd.float(0.05, 0.25);
      const t = new Date(start + h * 3600000);
      hourly.push({ hour: t.toISOString(), cost: round2((costImpact / hours) * shape) });
    }

    const asset = seeded(e.id + ":asset").pick(ASSET_FOR_TYPE[e.type] || ["shared-infra"]);

    return { ...e, asset, costImpact, hours, hourly };
  });
}

export async function eventCostsAsync(): Promise<EventCost[]> {
  return eventCosts(await listEvents());
}

export interface CostBreakdown {
  total: number;
  avgImpact: number;
  intensityPerMin: number;
  byRegion: Array<{ key: string; cost: number; events: number }>;
  byCustomer: Array<{ key: string; cost: number; events: number }>;
  byAsset: Array<{ key: string; cost: number; events: number }>;
  byHour: Array<{ hour: string; cost: number; events: number }>;
  hourOfDay: Array<{ hour: number; cost: number; events: number }>;
  heatmap: Array<{ date: string; hour: number; cost: number; events: number }>;
  tree: TreeNode;
  events: EventCost[];
}

export interface TreeNode {
  name: string;
  value?: number;
  events?: number;
  children?: TreeNode[];
}

export async function eventCostBreakdown(): Promise<CostBreakdown> {
  const costs = await eventCostsAsync();

  const byRegion: CostBreakdown["byRegion"] = [];
  const byCustomer: CostBreakdown["byCustomer"] = [];
  const byAsset: CostBreakdown["byAsset"] = [];
  const hourMap = new Map<string, { cost: number; events: Set<string> }>();
  const hodMap = new Map<number, { cost: number; events: Set<string> }>();
  const heatMap = new Map<string, { cost: number; events: Set<string> }>();

  const total = round2(costs.reduce((a, c) => a + c.costImpact, 0));

  for (const c of costs) {
    push(byRegion, c.region, c.costImpact);
    push(byCustomer, c.customer, c.costImpact);
    push(byAsset, c.asset, c.costImpact);
    for (const h of c.hourly) {
      const dt = new Date(h.hour);
      const hourKey = dt.toISOString().slice(0, 13) + ":00";
      const dayKey = dt.toISOString().slice(0, 10);
      add(hourMap, hourKey, h.cost, c.id);
      add(hodMap, dt.getUTCHours(), h.cost, c.id);
      add(heatMap, dayKey + "|" + dt.getUTCHours(), h.cost, c.id);
    }
  }

  const byHour = Array.from(hourMap.entries()).map(([hour, v]) => ({ hour, cost: round2(v.cost), events: v.events.size })).sort((a, b) => a.hour.localeCompare(b.hour));
  const hourOfDay = Array.from(hodMap.entries()).map(([hour, v]) => ({ hour, cost: round2(v.cost), events: v.events.size })).sort((a, b) => a.hour - b.hour);
  const heatmap = Array.from(heatMap.entries()).map(([k, v]) => {
    const [date, hour] = k.split("|");
    return { date, hour: Number(hour), cost: round2(v.cost), events: v.events.size };
  });

  sortDesc(byRegion);
  sortDesc(byCustomer);
  sortDesc(byAsset);

  return {
    total,
    avgImpact: round2(total / Math.max(1, costs.length)),
    intensityPerMin: round2(total / Math.max(1, costs.reduce((a, c) => a + (c.durationMin ?? 60), 0))),
    byRegion,
    byCustomer,
    byAsset,
    byHour,
    hourOfDay,
    heatmap,
    tree: buildTree(costs),
    events: costs,
  };
}

function buildTree(costs: EventCost[]): TreeNode {
  const root: TreeNode = { name: "All events", children: [] };
  for (const c of costs) {
    let region = root.children!.find((n) => n.name === c.region);
    if (!region) {
      region = { name: c.region, children: [] };
      root.children!.push(region);
    }
    let customer = region.children!.find((n) => n.name === c.customer);
    if (!customer) {
      customer = { name: c.customer, children: [] };
      region.children!.push(customer);
    }
    let asset = customer.children!.find((n) => n.name === c.asset);
    if (!asset) {
      asset = { name: c.asset, value: 0, events: 0, children: [] };
      customer.children!.push(asset);
    }
    asset.value = round2((asset.value || 0) + c.costImpact);
    asset.events = (asset.events || 0) + 1;
    const subtotal = customer.children!.reduce((a, n) => a + (n.value || 0), 0);
    customer.value = round2(subtotal);
    customer.events = customer.children!.reduce((a, n) => a + (n.events || 0), 0);
  }
  root.children!.forEach((r) => {
    r.value = round2(r.children!.reduce((a, n) => a + (n.value || 0), 0));
    r.events = r.children!.reduce((a, n) => a + (n.events || 0), 0);
  });
  return root;
}

function push(arr: Array<{ key: string; cost: number; events: number }>, key: string, cost: number) {
  const found = arr.find((x) => x.key === key);
  if (found) {
    found.cost = round2(found.cost + cost);
    found.events += 1;
  } else {
    arr.push({ key, cost: round2(cost), events: 1 });
  }
}

function add<K>(map: Map<K, { cost: number; events: Set<string> }>, key: K, cost: number, eventId: string) {
  let v = map.get(key);
  if (!v) {
    v = { cost: 0, events: new Set() };
    map.set(key, v);
  }
  v.cost += cost;
  v.events.add(eventId);
}

function sortDesc(arr: Array<{ cost: number }>) {
  arr.sort((a, b) => b.cost - a.cost);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
