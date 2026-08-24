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
