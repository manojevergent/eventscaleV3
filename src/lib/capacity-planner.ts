// Event capacity planner: given an event's expected concurrency, derives the
// API RPS and DB QPS (queriesPerRequest fan-out), then sizes each tier
// (App / TiProxy / TiDB / TiKV or RDS·Aurora writer + readers) with the
// configured headroom so peak utilization stays inside the target ceiling.

import { lookupInstanceSpec, InstanceSpec } from "@/lib/instance-catalog";

export type DbEngine = "tidb" | "aurora" | "rds";

export interface CapacityFactors {
  appRpsPerVcpu: number;
  tiproxyQpsPerVcpu: number;
  tidbQpsPerVcpu: number;
  tikvQpsPerVcpu: number;
  sqlWriterQpsPerVcpu: number;
  sqlReaderQpsPerVcpu: number;
}

export const DEFAULT_FACTORS: CapacityFactors = {
  appRpsPerVcpu: 1000,
  tiproxyQpsPerVcpu: 2500,
  tidbQpsPerVcpu: 1500,
  tikvQpsPerVcpu: 1200,
  sqlWriterQpsPerVcpu: 800,
  sqlReaderQpsPerVcpu: 1400,
};

export interface FleetNode {
  tier: string; // "app" | "tiproxy" | "tidb" | "tikv" | "sql-writer" | "sql-reader"
  instanceType: string;
  count: number;
  cpuUtilPct?: number; // observed average CPU, for reference
}

export interface PlannerInput {
  eventName: string;
  engine: DbEngine;
  concurrency: number; // peak concurrent users / connections
  requestsPerConcurrentPerSec: number; // API requests per user per second at peak
  queriesPerRequest: number; // DB queries per single API request (default 8)
  readRatio: number; // fraction of queries that are reads (0..1)
  headroomPct: number; // target idle capacity at peak, 20-25 recommended
  factors?: Partial<CapacityFactors>;
  fleet: FleetNode[]; // current fleet (from inventory or manual)
  awsMultiAz?: boolean; // RDS/aurora: use a second writer for HA
}

export interface TierPlan {
  tier: string;
  label: string;
  engine: DbEngine;
  instanceType: string;
  vcpu: number;
  memoryGb: number;
  pricePerHour: number;
  loadUnit: "rps" | "qps";
  load: number;
  perVcpuCapacity: number;
  perInstanceCapacity: number;
  currentCount: number;
  requiredInstances: number;
  currentUtilPct: number;
  projectedUtilPct: number; // utilization at peak with the required fleet
  delta: number;
  action: "scale-out" | "scale-in" | "keep" | "add" | "resize";
  reason: string;
  suggestion?: { instanceType: string; vcpu: number; memoryGb: number; count: number };
  currentCostPerHr: number;
  requiredCostPerHr: number;
  writerBottleneck?: boolean;
}

export interface PlannerResult {
  input: PlannerInput;
  derived: { rps: number; qps: number; readQps: number; writeQps: number; headroomCeilingPct: number };
  tiers: TierPlan[];
  summary: {
    currentCostPerHr: number;
    requiredCostPerHr: number;
    deltaCostPerHr: number;
    deltaInstances: number;
    bottleneck: string | null;
    risk: "healthy" | "warning" | "critical";
  };
  insights: string[];
}

export interface EventPreset {
  id: string;
  name: string;
  description: string;
  concurrency: number;
  requestsPerConcurrentPerSec: number;
  readRatio: number;
}

export const EVENT_PRESETS: EventPreset[] = [
  {
    id: "sports-final",
    name: "Sports Final (2M concurrent)",
    description: "Live match with heavy polling and score updates",
    concurrency: 2_000_000,
    requestsPerConcurrentPerSec: 0.05,
    readRatio: 0.85,
  },
  {
    id: "flash-sale",
    name: "Flash Sale (1M concurrent)",
    description: "High write pressure from cart + checkout",
    concurrency: 1_000_000,
    requestsPerConcurrentPerSec: 0.1,
    readRatio: 0.7,
  },
  {
    id: "product-launch",
    name: "Product Launch (500k concurrent)",
    description: "Landing + catalog browsing, moderate load",
    concurrency: 500_000,
    requestsPerConcurrentPerSec: 0.08,
    readRatio: 0.9,
  },
];

export const ENGINE_TIERS: Record<DbEngine, string[]> = {
  tidb: ["app", "tiproxy", "tidb", "tikv"],
  aurora: ["app", "sql-writer", "sql-reader"],
  rds: ["app", "sql-writer", "sql-reader"],
};

export const TIER_LABELS: Record<string, string> = {
  app: "App / UMS",
  tiproxy: "TiProxy",
  tidb: "TiDB",
  tikv: "TiKV",
  "sql-writer": "Writer",
  "sql-reader": "Readers",
};

export const DEFAULT_INSTANCES: Record<DbEngine, Record<string, string>> = {
  tidb: { app: "m5.4xlarge", tiproxy: "c8g.4xlarge", tidb: "m8g.4xlarge", tikv: "r8g.4xlarge" },
  aurora: { app: "m5.4xlarge", "sql-writer": "db.r6g.4xlarge", "sql-reader": "db.r6g.4xlarge" },
  rds: { app: "m5.4xlarge", "sql-writer": "db.r6g.4xlarge", "sql-reader": "db.r6g.4xlarge" },
};

function factorsOf(input: PlannerInput): CapacityFactors {
  return { ...DEFAULT_FACTORS, ...(input.factors ?? {}) };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function buildTier(
  input: PlannerInput,
  factors: CapacityFactors,
  tier: string,
  instanceType: string,
  currentCount: number,
): TierPlan {
  const spec: InstanceSpec = lookupInstanceSpec(instanceType) ?? { instanceType, vcpu: 16, memoryGb: 64, pricePerHour: 0.8, family: "ec2" };
  const qps = input.concurrency * input.requestsPerConcurrentPerSec * input.queriesPerRequest;
  const rps = input.concurrency * input.requestsPerConcurrentPerSec;

  let load = 0;
  let perVcpuCapacity = 0;
  let loadUnit: "rps" | "qps" = "qps";

  switch (tier) {
    case "app":
      load = rps;
      perVcpuCapacity = factors.appRpsPerVcpu;
      loadUnit = "rps";
      break;
    case "tiproxy":
      load = qps;
      perVcpuCapacity = factors.tiproxyQpsPerVcpu;
      break;
    case "tidb":
      load = qps;
      perVcpuCapacity = factors.tidbQpsPerVcpu;
      break;
    case "tikv":
      load = qps;
      perVcpuCapacity = factors.tikvQpsPerVcpu;
      break;
    case "sql-writer":
      load = qps * (1 - input.readRatio);
      perVcpuCapacity = factors.sqlWriterQpsPerVcpu;
      break;
    case "sql-reader":
      load = qps * input.readRatio;
      perVcpuCapacity = factors.sqlReaderQpsPerVcpu;
      break;
  }

  const perInstanceCapacity = perVcpuCapacity * spec.vcpu;
  const ceiling = 1 - input.headroomPct / 100; // e.g. 75% at 25% headroom
  const rawInstances = perInstanceCapacity > 0 ? load / (perInstanceCapacity * ceiling) : 0;
  // Aurora / RDS have a single writer (2 with Multi-AZ). Raw need beyond that
  // is reported as a write-path bottleneck rather than an unbounded scale-out.
  const isWriter = tier === "sql-writer";
  let requiredInstances = isWriter ? (input.awsMultiAz ? 2 : 1) : Math.max(0, Math.ceil(rawInstances));
  const writerBottleneck = isWriter && rawInstances > requiredInstances;
  if (!isWriter && requiredInstances === 0 && tier === "sql-reader") requiredInstances = 0;

  const currentCapacity = currentCount * perInstanceCapacity;
  const currentUtilPct = currentCapacity > 0 ? Math.min(100, (load / currentCapacity) * 100) : 0;
  const projectedUtilPct = requiredInstances * perInstanceCapacity > 0 ? Math.min(100, (load / (requiredInstances * perInstanceCapacity)) * 100) : 0;

  const delta = requiredInstances - currentCount;
  const action: TierPlan["action"] =
    delta > 0 ? (currentCount === 0 ? "add" : "scale-out") : delta < 0 ? "scale-in" : "keep";

  const util = currentCapacity > 0 ? (load / currentCapacity) * 100 : 0;
  let reason: string;
  if (isWriter && writerBottleneck) {
    reason = `Write path exceeds the ${requiredInstances === 2 ? "Multi-AZ" : "single"} writer ceiling. Shard writes or move to TiDB.`;
  } else if (util > 100) reason = `Peak load would exceed current fleet by ${round2(util - 100)}%.`;
  else if (util > ceiling * 100) reason = `Peak would push utilization to ${round2(util)}% — above the ${Math.round(ceiling * 100)}% ceiling.`;
  else reason = `Fits with ${round2(100 - util)}% headroom.`;

  // Suggestion: pick a catalog size that keeps instance count sensible.
  let suggestion: TierPlan["suggestion"];
  const neededCapacity = load / ceiling;
  const oversized = perInstanceCapacity > 0 && currentCount > 0 && load / (currentCount * perInstanceCapacity) < 0.15 && currentCount > 4;
  if (oversized) {
    const half = halfSize(spec);
    suggestion = half
      ? {
          instanceType: half.instanceType,
          vcpu: half.vcpu,
          memoryGb: half.memoryGb,
          count: Math.max(requiredInstances, Math.ceil(neededCapacity / (factorsByTier(factors, tier) * half.vcpu))),
        }
      : undefined;
  }

  return {
    tier,
    label: TIER_LABELS[tier] ?? tier,
    engine: input.engine,
    instanceType,
    vcpu: spec.vcpu,
    memoryGb: spec.memoryGb,
    pricePerHour: spec.pricePerHour,
    loadUnit,
    load: round2(load),
    perVcpuCapacity,
    perInstanceCapacity: round2(perInstanceCapacity),
    currentCount,
    requiredInstances,
    currentUtilPct: round2(currentUtilPct),
    projectedUtilPct: round2(projectedUtilPct),
    delta,
    action,
    reason,
    suggestion,
    currentCostPerHr: round2(currentCount * spec.pricePerHour),
    requiredCostPerHr: round2(requiredInstances * spec.pricePerHour),
    writerBottleneck: writerBottleneck || undefined,
  };
}

function factorsByTier(f: CapacityFactors, tier: string): number {
  switch (tier) {
    case "app":
      return f.appRpsPerVcpu;
    case "tiproxy":
      return f.tiproxyQpsPerVcpu;
    case "tidb":
      return f.tidbQpsPerVcpu;
    case "tikv":
      return f.tikvQpsPerVcpu;
    case "sql-writer":
      return f.sqlWriterQpsPerVcpu;
    default:
      return f.sqlReaderQpsPerVcpu;
  }
}

function halfSize(spec: InstanceSpec): InstanceSpec | null {
  const m = spec.instanceType.toLowerCase().match(/^(\w+\.\d+xlarge)$/);
  if (!m) return null;
  const cur = lookupInstanceSpec(spec.instanceType);
  if (!cur) return null;
  const prefix = spec.instanceType.replace(/(\d)xlarge$/, "");
  const half = parseInt(spec.instanceType.match(/(\d)xlarge$/)?.[1] ?? "4", 10) / 2;
  const cand = `${prefix}${half}xlarge`;
  const s = lookupInstanceSpec(cand);
  return s && s.vcpu < cur.vcpu ? s : null;
}

export function planCapacity(input: PlannerInput): PlannerResult {
  const factors = factorsOf(input);
  const tiers = ENGINE_TIERS[input.engine].map((tier) => {
    const fleet = input.fleet.find((f) => f.tier === tier);
    const instanceType = fleet?.instanceType || DEFAULT_INSTANCES[input.engine][tier] || "m5.4xlarge";
    return buildTier(input, factors, tier, instanceType, fleet?.count ?? 0);
  });

  const qps = input.concurrency * input.requestsPerConcurrentPerSec * input.queriesPerRequest;
  const rps = input.concurrency * input.requestsPerConcurrentPerSec;
  const ceiling = 1 - input.headroomPct / 100;

  const sorted = [...tiers].sort((a, b) => b.projectedUtilPct - a.projectedUtilPct);
  const writeTier = tiers.find((t) => t.tier === "sql-writer");
  const writeBottleneck = writeTier?.writerBottleneck === true;
  const bottleneck = writeBottleneck ? writeTier!.label : sorted[0]?.projectedUtilPct >= ceiling * 100 ? sorted[0].label : null;

  const currentCostPerHr = round2(tiers.reduce((s, t) => s + t.currentCostPerHr, 0));
  const requiredCostPerHr = round2(tiers.reduce((s, t) => s + t.requiredCostPerHr, 0));
  const deltaInstances = tiers.reduce((s, t) => s + t.delta, 0);

  const maxUtil = Math.max(...tiers.map((t) => t.projectedUtilPct));
  const risk: PlannerResult["summary"]["risk"] =
    bottleneck || maxUtil > 95 ? "critical" : maxUtil > ceiling * 100 ? "warning" : "healthy";

  const insights: string[] = [];
  const app = tiers.find((t) => t.tier === "app");
  if (app && app.currentUtilPct < 15) {
    insights.push(
      `App tier is over-provisioned (${app.currentUtilPct}% at peak). Consider right-sizing or scaling in to reduce idle capacity spend.`,
    );
  }
  if (writeBottleneck) {
    insights.push(
      `${writeTier!.label} is the write bottleneck: peak write QPS exceeds what a ${input.awsMultiAz ? "Multi-AZ" : "single"} writer can hold. Consider Aurora Serverless v2, partitioning writes, or moving to TiDB for horizontal write scaling.`,
    );
  } else if (bottleneck) {
    insights.push(`Bottleneck: ${bottleneck}. Scale out before the event window to keep headroom above ${input.headroomPct}%.`);
  }
  if (deltaInstances > 0) {
    insights.push(`Recommended net scale-out of ${deltaInstances} instance(s) across tiers.`);
  } else if (deltaInstances < 0) {
    insights.push(`Recommended net scale-in of ${Math.abs(deltaInstances)} instance(s) — current fleet carries more headroom than the ${input.headroomPct}% target.`);
  }
  if (writeTier && !writeBottleneck && writeTier.projectedUtilPct > 90) {
    insights.push(`Write path is saturated. Move writes to Aurora or consider partitioning writes across writers.`);
  }
  insights.push(
    `Every 1 API request fans out to ${input.queriesPerRequest} SQL queries, so ${rps.toLocaleString()} RPS drives ${qps.toLocaleString()} QPS.`,
  );

  return {
    input,
    derived: {
      rps: round2(rps),
      qps: round2(qps),
      readQps: round2(qps * input.readRatio),
      writeQps: round2(qps * (1 - input.readRatio)),
      headroomCeilingPct: Math.round(ceiling * 100),
    },
    tiers,
    summary: { currentCostPerHr, requiredCostPerHr, deltaCostPerHr: round2(requiredCostPerHr - currentCostPerHr), deltaInstances, bottleneck, risk },
    insights,
  };
}

export function defaultFleet(engine: DbEngine, counts?: Partial<Record<string, number>>): FleetNode[] {
  const defaults: Record<DbEngine, FleetNode[]> = {
    tidb: [
      { tier: "app", instanceType: "m5.4xlarge", count: 12 },
      { tier: "tiproxy", instanceType: "c8g.4xlarge", count: 3 },
      { tier: "tidb", instanceType: "m8g.4xlarge", count: 16 },
      { tier: "tikv", instanceType: "r8g.4xlarge", count: 13 },
    ],
    aurora: [
      { tier: "app", instanceType: "m5.4xlarge", count: 12 },
      { tier: "sql-writer", instanceType: "db.r6g.4xlarge", count: 1 },
      { tier: "sql-reader", instanceType: "db.r6g.4xlarge", count: 2 },
    ],
    rds: [
      { tier: "app", instanceType: "m5.4xlarge", count: 12 },
      { tier: "sql-writer", instanceType: "db.r6g.4xlarge", count: 1 },
      { tier: "sql-reader", instanceType: "db.r6g.4xlarge", count: 2 },
    ],
  };
  return defaults[engine].map((n) => ({ ...n, count: counts?.[n.tier] ?? n.count }));
}

export const DEFAULT_INPUT: PlannerInput = {
  eventName: "Sports Final",
  engine: "tidb",
  concurrency: 2_000_000,
  requestsPerConcurrentPerSec: 0.05,
  queriesPerRequest: 8,
  readRatio: 0.85,
  headroomPct: 25,
  awsMultiAz: true,
  fleet: defaultFleet("tidb"),
};

// ---------------------------------------------------------------------------
// API workload groups: model the API surface as named groups of query sets,
// e.g. a group "Checkout" with rows [3 APIs × 10 queries, 8 APIs × 12 queries,
// 10 APIs × 6 queries]. Traffic is assumed to spread evenly across APIs, so
// the group's effective fan-out is the API-weighted average of queries.
// ---------------------------------------------------------------------------

export interface ApiGroupRow {
  id: string;
  count: number; // how many APIs share this query profile
  queries: number; // DB queries per request for these APIs
}

export interface ApiGroup {
  id: string;
  name: string;
  rows: ApiGroupRow[];
}

export interface ApiGroupRowStat extends ApiGroupRow {
  sharePct: number; // share of the group's total API traffic
  queriesFanout: number; // count × queries
}

export interface ApiGroupStats {
  totalApis: number;
  weightedQueriesPerRequest: number; // effective queries/request for the whole group
  totalQueriesFanout: number; // Σ count × queries
  rows: ApiGroupRowStat[];
}

export function computeApiGroupStats(group: ApiGroup): ApiGroupStats | null {
  const rows = group.rows.filter((r) => r.count > 0 && r.queries > 0);
  if (rows.length === 0) return null;
  const totalApis = rows.reduce((s, r) => s + r.count, 0);
  const totalQueriesFanout = rows.reduce((s, r) => s + r.count * r.queries, 0);
  return {
    totalApis,
    weightedQueriesPerRequest: Math.round((totalQueriesFanout / totalApis) * 100) / 100,
    totalQueriesFanout,
    rows: rows.map((r) => ({
      ...r,
      sharePct: Math.round((r.count / totalApis) * 1000) / 10,
      queriesFanout: r.count * r.queries,
    })),
  };
}

export function makeApiGroupRow(count = 1, queries = 8): ApiGroupRow {
  return { id: "r_" + Math.random().toString(36).slice(2, 8), count, queries };
}

export function makeApiGroup(name = "API group", rows?: Array<{ count: number; queries: number }>): ApiGroup {
  return {
    id: "g_" + Math.random().toString(36).slice(2, 8),
    name,
    rows: (rows || [{ count: 1, queries: 8 }]).map((r) => makeApiGroupRow(r.count, r.queries)),
  };
}
