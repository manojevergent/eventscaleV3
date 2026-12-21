// Deterministic, seeded generators for demo/drift mode.
// Same (seed, key, timestamp) always yields the same number, so the
// dashboards are stable across refreshes and look like a real platform.
// All catalog generators no-op when mock data has been purged.

import { isMockEnabled } from "@/lib/mock-mode";

export function hashSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function mulberry32(a: number) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seeded(seed: string) {
  const rnd = mulberry32(hashSeed(seed));
  return {
    float: (min: number, max: number) => rnd() * (max - min) + min,
    int: (min: number, max: number) => Math.floor(rnd() * (max - min + 1)) + min,
    pick: <T,>(arr: T[]): T => arr[Math.floor(rnd() * arr.length)],
    chance: (p: number) => rnd() < p,
  };
}

// ---- AWS asset catalog ----

const EC2_INSTANCE_TYPES = [
  { type: "t3.micro", vcpu: 2, mem: 1, rate: 0.0084 },
  { type: "t3.medium", vcpu: 2, mem: 4, rate: 0.0416 },
  { type: "m5.large", vcpu: 2, mem: 8, rate: 0.096 },
  { type: "m5.xlarge", vcpu: 4, mem: 16, rate: 0.192 },
  { type: "c5.xlarge", vcpu: 4, mem: 8, rate: 0.17 },
  { type: "c5.2xlarge", vcpu: 8, mem: 16, rate: 0.34 },
  { type: "r5.large", vcpu: 2, mem: 16, rate: 0.126 },
  { type: "r5.xlarge", vcpu: 4, mem: 32, rate: 0.252 },
  { type: "g4dn.xlarge", vcpu: 4, mem: 16, rate: 0.526 },
];

const AWS_REGIONS = ["us-east-1", "us-west-2", "eu-west-1", "ap-south-1", "eu-central-1"];
const GCP_REGIONS = ["us-central1", "us-east1", "us-west1", "europe-west1", "asia-south1"];

const AWS_SERVICES: Record<string, { types: string[]; rate: [number, number] }> = {
  AmazonEC2: { types: EC2_INSTANCE_TYPES.map((t) => t.type), rate: [0.008, 0.5] },
  AmazonS3: { types: ["Bucket"], rate: [0.02, 0.4] },
  AmazonRDS: { types: ["db.t3.medium", "db.m5.large", "db.r5.large"], rate: [0.04, 0.3] },
  AWSLambda: { types: ["Function"], rate: [0.005, 0.2] },
  AmazonDynamoDB: { types: ["Table"], rate: [0.02, 0.6] },
  AmazonElasticLoadBalancing: { types: ["LoadBalancer"], rate: [0.02, 0.12] },
  AmazonECS: { types: ["Cluster"], rate: [0.02, 0.2] },
  AmazonRoute53: { types: ["HostedZone"], rate: [0.005, 0.06] },
  AmazonCloudFront: { types: ["Distribution"], rate: [0.01, 0.15] },
  AmazonSNS: { types: ["Topic"], rate: [0.001, 0.02] },
  AmazonEBS: { types: ["Volume"], rate: [0.01, 0.3] },
};

const GCP_SERVICES: Record<string, { types: string[]; rate: [number, number] }> = {
  "Compute Engine": { types: ["n1-standard-2", "n2-standard-4", "e2-medium"], rate: [0.02, 0.4] },
  "Cloud Storage": { types: ["Bucket"], rate: [0.01, 0.3] },
  "Cloud SQL": { types: ["db-n1-standard-1", "db-n1-standard-2"], rate: [0.03, 0.5] },
  BigQuery: { types: ["Dataset"], rate: [0.02, 0.6] },
  "GKE Cluster": { types: ["Cluster"], rate: [0.04, 0.8] },
  "Cloud Load Balancing": { types: ["ForwardingRule"], rate: [0.02, 0.1] },
  "Pub/Sub": { types: ["Subscription"], rate: [0.001, 0.05] },
  "Cloud Functions": { types: ["Function"], rate: [0.001, 0.1] },
};

export interface MockAsset {
  service: string;
  resourceId: string;
  region: string;
  name: string;
  resourceType: string;
  metadata: Record<string, unknown>;
  estMonthlyCost: number;
}

export function genAwsAssets(accountSeed: string, regions?: string[]): MockAsset[] {
  if (!isMockEnabled()) return [];
  const regs = (regions && regions.length ? regions : AWS_REGIONS);
  const out: MockAsset[] = [];
  const services = Object.keys(AWS_SERVICES);
  services.forEach((service, si) => {
    const catalog = AWS_SERVICES[service];
    const rnd = seeded(accountSeed + ":" + service);
    const count = rnd.int(2, service === "AmazonEC2" ? 14 : 6);
    for (let i = 0; i < count; i++) {
      const region = regs[rnd.int(0, regs.length - 1)];
      const type = rnd.pick(catalog.types);
      const n = rnd.int(1000, 9999);
      const resourceId = `${service}${si}-${n}`;
      const [r0, r1] = catalog.rate;
      const rate = rnd.float(r0, r1);
      const name =
        service === "AmazonS3"
          ? `${accountSeed.replace(/-/g, "").slice(0, 8)}-${n}`
          : `${service.replace("Amazon", "").replace("AWS", "")}-${n}`.toLowerCase();
      const metadata: Record<string, unknown> = {};
      if (service === "AmazonEC2") {
        const inst = EC2_INSTANCE_TYPES.find((t) => t.type === type);
        metadata.vcpu = inst?.vcpu;
        metadata.memory_gb = inst?.mem;
        metadata.instance_type = type;
        metadata.state = rnd.pick(["running", "running", "running", "stopped"]);
        metadata.tags = { Environment: rnd.pick(["prod", "staging", "dev"]), Team: rnd.pick(["core", "growth", "data"]) };
        metadata.cpu_util = rnd.float(8, 92);
      } else if (service === "AmazonRDS") {
        metadata.engine = rnd.pick(["postgres", "mysql"]);
        metadata.multi_az = rnd.chance(0.4);
      } else if (service === "AWSLambda") {
        metadata.runtime = rnd.pick(["nodejs20.x", "python3.12", "go1.x"]);
        metadata.invocations_per_day = rnd.int(200, 80000);
      } else if (service === "AmazonS3") {
        metadata.storage_gb = rnd.int(50, 4000);
        metadata.versioning = rnd.chance(0.5);
      }
      out.push({
        service,
        resourceId,
        region,
        name,
        resourceType: type,
        metadata,
        estMonthlyCost: Math.round(rate * 730 * 100) / 100,
      });
    }
  });
  return out;
}

export function genGcpAssets(accountSeed: string, regions?: string[]): MockAsset[] {
  if (!isMockEnabled()) return [];
  const regs = (regions && regions.length ? regions : GCP_REGIONS);
  const out: MockAsset[] = [];
  Object.keys(GCP_SERVICES).forEach((service) => {
    const catalog = GCP_SERVICES[service];
    const rnd = seeded(accountSeed + ":gcp:" + service);
    const count = rnd.int(1, service === "Compute Engine" ? 10 : 5);
    for (let i = 0; i < count; i++) {
      const region = regs[rnd.int(0, regs.length - 1)];
      const type = rnd.pick(catalog.types);
      const n = rnd.int(1000, 9999);
      const [r0, r1] = catalog.rate;
      const rate = rnd.float(r0, r1);
      const metadata: Record<string, unknown> = {};
      if (service === "Compute Engine") {
        metadata.machine_type = type;
        metadata.status = rnd.pick(["RUNNING", "RUNNING", "RUNNING", "TERMINATED"]);
        metadata.tags = { env: rnd.pick(["prod", "dev"]) };
      } else if (service === "Cloud SQL") {
        metadata.database_version = rnd.pick(["POSTGRES_14", "MYSQL_8_0"]);
      }
      out.push({
        service,
        resourceId: `gcp-${service.replace(/\s+/g, "-").toLowerCase()}-${n}`,
        region,
        name: `${service.replace(/\s+/g, "-").toLowerCase()}-${n}`,
        resourceType: type,
        metadata,
        estMonthlyCost: Math.round(rate * 730 * 100) / 100,
      });
    }
  });
  return out;
}

// ---- New Relic entity generator ----

const NR_APPS = ["checkout-api", "orders-svc", "payments-gw", "auth-svc", "search-api", "inventory-svc"];
const NR_REGIONS = ["us-east-1", "eu-west-1", "ap-south-1"];

export interface NrEntity {
  id: string;
  name: string;
  appName: string;
  language: string;
  region: string;
  apdex: number;
  throughput: number; // rpm
  avgDurationMs: number;
  errorRate: number;
  entityType: string;
}

export function genNrEntities(accountSeed: string): NrEntity[] {
  if (!isMockEnabled()) return [];
  return NR_APPS.map((app, i) => {
    const rnd = seeded(accountSeed + ":nr:" + app);
    return {
      id: "nr-" + i,
      name: app,
      appName: app,
      language: rnd.pick(["node", "java", "python", "go"]),
      region: NR_REGIONS[i % NR_REGIONS.length],
      apdex: rnd.float(0.7, 0.99),
      throughput: rnd.int(200, 9000),
      avgDurationMs: rnd.float(30, 900),
      errorRate: rnd.float(0.05, 2.5),
      entityType: rnd.pick(["APPLICATION", "SERVICE", "HOST"]),
    };
  });
}

export function genNrCustomers(): string[] {
  if (!isMockEnabled()) return [];
  return ["Netflix", "Acme Corp", "Wayne Enterprises", "Globex Payments", "Umbrella Corp", "Initech"];
}

// ---- Cost generators (deterministic hourly, amortized-aware) ----

// Hourly cost for a resource given an absolute hour index.
export function hourlyResourceCost(
  seed: string,
  hourIndex: number,
  dailyAvg: number
): number {
  const rnd = seeded(seed + ":h" + hourIndex);
  const dow = ((hourIndex / 24) | 0) % 7;
  const weekend = dow === 5 || dow === 6 ? 0.55 : 1;
  const hourOfDay = hourIndex % 24;
  const business = hourOfDay >= 7 && hourOfDay <= 22 ? 1 : 0.62;
  const wave = Math.sin((hourIndex % 24) * (Math.PI / 12)) * 0.12 + 1;
  const drift = Math.sin(hourIndex / 37) * 0.08 + 1;
  const noise = rnd.float(0.85, 1.15);
  return Math.max(0.0001, (dailyAvg / 24) * weekend * business * wave * drift * noise);
}

export function dailySeries(
  seed: string,
  days: number,
  dailyAvg: number
): Array<{ time: string; current: number; previous: number; change: number }> {
  const out = [];
  for (let d = 0; d < days; d++) {
    const rnd = seeded(seed + ":d" + d);
    const current = dailyAvg * rnd.float(0.75, 1.3);
    const previous = dailyAvg * rnd.float(0.6, 1.1);
    const ts = new Date(Date.now() - (days - d - 1) * 86400000);
    out.push({
      time: ts.toISOString(),
      current: round2(current),
      previous: round2(previous),
      change: round2(((current - previous) / (previous || 1)) * 100),
    });
  }
  return out;
}

export function hourlySeries(
  seed: string,
  hours: number,
  hourlyAvg: number
): Array<{ time: string; current: number; previous: number; change: number }> {
  const out = [];
  const now = Date.now();
  const start = now - hours * 3600000;
  for (let i = 0; i < hours; i++) {
    const t = start + i * 3600000;
    const idx = Math.floor(t / 3600000);
    const current = hourlyResourceCost(seed, idx, hourlyAvg * 24);
    const prev = hourlyResourceCost(seed, idx - 24, hourlyAvg * 24);
    out.push({
      time: new Date(t).toISOString(),
      current: round2(current),
      previous: round2(prev),
      change: round2(((current - prev) / (prev || 1)) * 100),
    });
  }
  return out;
}

export function forecastSeries(
  seed: string,
  days: number,
  dailyAvg: number,
  growthPct: number
): Array<{ time: string; current: number }> {
  const out = [];
  const start = Date.now();
  for (let i = 1; i <= days; i++) {
    const rnd = seeded(seed + ":fc:" + i);
    const t = start + i * 86400000;
    const base = dailyAvg * Math.pow(1 + growthPct / 100, i / 30);
    const noise = rnd.float(0.92, 1.08);
    out.push({ time: new Date(t).toISOString(), current: round2(base * noise) });
  }
  return out;
}

export function trendAnomalies(
  seed: string,
  days: number,
  dailyAvg: number
): Array<{ date: string; actual: number; expected: number; deviation: number; severity: string }> {
  const out = [];
  for (let d = days - 1; d >= 0; d--) {
    const rnd = seeded(seed + ":an:" + d);
    const ts = new Date(Date.now() - d * 86400000);
    const expected = dailyAvg;
    const actual = dailyAvg * rnd.float(0.9, 1.05);
    const deviation = round2(((actual - expected) / expected) * 100);
    if (Math.abs(deviation) > 5) {
      out.push({
        date: ts.toISOString().slice(0, 10),
        actual: round2(actual),
        expected: round2(expected),
        deviation,
        severity: Math.abs(deviation) > 15 ? "high" : "medium",
      });
    }
  }
  return out;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
