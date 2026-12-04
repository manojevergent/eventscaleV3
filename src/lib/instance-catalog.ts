// Instance catalog: vCPU / memory / on-demand price for the instance classes
// used in capacity planning. Prices are approximate us-east-1 on-demand rates
// and are overridden when live AWS data is fetched.

export interface InstanceSpec {
  instanceType: string;
  vcpu: number;
  memoryGb: number;
  pricePerHour: number;
  family: "ec2" | "rds";
}

const EC2_SPECS: Record<string, [number, number, number]> = {
  // [vcpu, memoryGb, $/hr]
  "t3.xlarge": [4, 16, 0.1664],
  "t3.2xlarge": [8, 32, 0.3328],
  "t4g.xlarge": [4, 16, 0.1344],
  "t4g.2xlarge": [8, 32, 0.2688],
  "m5.xlarge": [4, 16, 0.192],
  "m5.2xlarge": [8, 32, 0.384],
  "m5.4xlarge": [16, 64, 0.768],
  "m5.8xlarge": [32, 128, 1.536],
  "m6i.4xlarge": [16, 64, 0.768],
  "m6i.8xlarge": [32, 128, 1.536],
  "m7g.4xlarge": [16, 64, 0.7328],
  "m7g.8xlarge": [32, 128, 1.4656],
  "m8g.4xlarge": [16, 64, 0.5858],
  "m8g.8xlarge": [32, 128, 1.1716],
  "m8g.12xlarge": [48, 192, 1.7574],
  "c5.4xlarge": [16, 32, 0.68],
  "c5.9xlarge": [36, 72, 1.53],
  "c6i.4xlarge": [16, 32, 0.68],
  "c6i.8xlarge": [32, 64, 1.36],
  "c7g.4xlarge": [16, 32, 0.6544],
  "c8g.4xlarge": [16, 32, 0.5235],
  "c8g.8xlarge": [32, 64, 1.047],
  "r5.4xlarge": [16, 128, 1.008],
  "r5.8xlarge": [32, 256, 2.016],
  "r6i.4xlarge": [16, 128, 1.008],
  "r6i.8xlarge": [32, 256, 2.016],
  "r7g.4xlarge": [16, 128, 0.9648],
  "r7g.8xlarge": [32, 256, 1.9296],
  "r8g.4xlarge": [16, 128, 0.7718],
  "r8g.8xlarge": [32, 256, 1.5437],
  "r8g.12xlarge": [48, 384, 2.3155],
  "r8g.16xlarge": [64, 512, 3.0873],
};

const RDS_SPECS: Record<string, [number, number, number]> = {
  "db.r6g.2xlarge": [8, 64, 0.688],
  "db.r6g.4xlarge": [16, 128, 1.376],
  "db.r6g.8xlarge": [32, 256, 2.752],
  "db.r6i.2xlarge": [8, 64, 0.688],
  "db.r6i.4xlarge": [16, 128, 1.376],
  "db.r6i.8xlarge": [32, 256, 2.752],
  "db.m6g.2xlarge": [8, 32, 0.352],
  "db.m6g.4xlarge": [16, 64, 0.704],
  "db.m6g.8xlarge": [32, 128, 1.408],
  "db.r5.2xlarge": [8, 64, 0.56],
  "db.r5.4xlarge": [16, 128, 1.12],
  "db.r5.8xlarge": [32, 256, 2.24],
};

function build(family: "ec2" | "rds", map: Record<string, [number, number, number]>): Map<string, InstanceSpec> {
  const m = new Map<string, InstanceSpec>();
  for (const [instanceType, [vcpu, memoryGb, pricePerHour]] of Object.entries(map)) {
    m.set(instanceType, { instanceType, vcpu, memoryGb, pricePerHour, family });
  }
  return m;
}

const EC2 = build("ec2", EC2_SPECS);
const RDS = build("rds", RDS_SPECS);

export function lookupInstanceSpec(instanceType: string): InstanceSpec | null {
  if (!instanceType) return null;
  const t = instanceType.toLowerCase();
  return EC2.get(t) ?? RDS.get(t) ?? null;
}

export function inferSpec(instanceType: string): InstanceSpec {
  const known = lookupInstanceSpec(instanceType);
  if (known) return known;
  const m = instanceType.toLowerCase().match(/([a-z])(\d)g?[a-z]*\.(\d+)xlarge/);
  const vcpu = m ? parseInt(m[3], 10) * 4 : 4;
  const memoryGb = m ? vcpu * (m[1] === "r" ? 8 : m[1] === "m" ? 4 : 2) : 16;
  return { instanceType, vcpu, memoryGb, pricePerHour: Math.round(vcpu * 0.05 * 100) / 100, family: instanceType.startsWith("db.") ? "rds" : "ec2" };
}

export function listCatalogTypes(): string[] {
  return [...Array.from(EC2.keys()), ...Array.from(RDS.keys())].sort();
}

// ---------------------------------------------------------------------------
// Hourly rate derivation
//
// AWS on-demand pricing is linear in size within a family, so one base rate per
// family (priced at xlarge = 4 vCPU) times a size multiplier reproduces the
// whole family instead of enumerating hundreds of types. us-east-1 Linux
// on-demand; regional variance is a few percent.
// ---------------------------------------------------------------------------

const FAMILY_RATE_PER_XLARGE: Record<string, number> = {
  // EC2 burstable
  t2: 0.1856, t3: 0.1664, t3a: 0.1504, t4g: 0.1344,
  // EC2 general purpose
  m3: 0.266, m4: 0.2, m5: 0.192, m5a: 0.172, m5n: 0.238,
  m6a: 0.1728, m6g: 0.154, m6i: 0.192, m7a: 0.2317, m7g: 0.1632, m7i: 0.2016,
  m8g: 0.1465,
  // EC2 compute optimised
  c4: 0.199, c5: 0.17, c5a: 0.154, c6a: 0.153, c6g: 0.136, c6i: 0.17,
  c7a: 0.2054, c7g: 0.1445, c7i: 0.1785, c8g: 0.1309,
  // EC2 memory optimised
  r4: 0.266, r5: 0.252, r5a: 0.226, r5b: 0.298, r5n: 0.298,
  r6a: 0.2268, r6g: 0.2016, r6i: 0.252, r7a: 0.3048, r7g: 0.2412, r7i: 0.2646,
  r8g: 0.1930, x8g: 0.4, x8i: 0.5, x2gd: 0.668,
  // RDS (db.* prefix stripped before lookup)
  "db.t3": 0.272, "db.t4g": 0.256,
  "db.m5": 0.342, "db.m6g": 0.178, "db.m6i": 0.342, "db.m7g": 0.1908,
  "db.r5": 0.29, "db.r6g": 0.344, "db.r6i": 0.344, "db.r7g": 0.3629,
  "db.r7i": 0.3806, "db.r8g": 0.3805,
};

// Size relative to xlarge (4 vCPU).
const SIZE_MULT: Record<string, number> = {
  nano: 0.03125, micro: 0.0625, small: 0.125, medium: 0.25, large: 0.5,
  xlarge: 1, metal: 24,
};

function sizeMultiplier(size: string): number {
  if (SIZE_MULT[size] != null) return SIZE_MULT[size];
  const n = size.match(/^(\d+)xlarge$/);
  return n ? parseInt(n[1], 10) : 1;
}

// Family key for rate lookup: "db.r6i.4xlarge" -> "db.r6i", "m5.large" -> "m5".
function splitType(instanceType: string): { family: string; size: string } | null {
  const t = String(instanceType || "").toLowerCase().trim();
  const m = t.match(/^((?:db\.)?[a-z0-9]+)\.([a-z0-9]+)$/);
  return m ? { family: m[1], size: m[2] } : null;
}

// On-demand $/hour for any instance type. Explicit catalog entries win; the
// family formula covers everything else. Returns null only for types that
// carry no size at all (db.serverless, "Function", "Bucket", ...).
export function hourlyRateFor(instanceType: string): number | null {
  const known = lookupInstanceSpec(instanceType);
  if (known) return known.pricePerHour;
  const parts = splitType(instanceType);
  if (!parts) return null;
  const base = FAMILY_RATE_PER_XLARGE[parts.family];
  if (base == null) return null;
  return Math.round(base * sizeMultiplier(parts.size) * 10000) / 10000;
}

// Real hours in the calendar month containing `d` — 672 / 696 / 720 / 744.
// Monthly cost is hourlyRate * hoursInMonth, never a flat 730.
export function hoursInMonth(d: Date | string | number = new Date()): number {
  const dt = new Date(d);
  return new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate() * 24;
}

// Hours of `month` that fall inside [fromMs, toMs) — used to prorate a window
// that straddles a month boundary against each month's own hour count.
export function monthlyCostToWindow(monthlyCost: number, fromMs: number, toMs: number): number {
  if (!(monthlyCost > 0) || toMs <= fromMs) return 0;
  let total = 0;
  let cursor = fromMs;
  while (cursor < toMs) {
    const d = new Date(cursor);
    const monthEnd = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
    const sliceEnd = Math.min(monthEnd, toMs);
    total += (monthlyCost / hoursInMonth(cursor)) * ((sliceEnd - cursor) / 3600000);
    cursor = sliceEnd;
  }
  return total;
}
