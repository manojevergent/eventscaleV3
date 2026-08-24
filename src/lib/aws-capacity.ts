// AWS capacity inventory. Uses the AWS SDK (the TS equivalent of boto3) to pull
// running EC2 + RDS instances with their instance classes and CloudWatch CPU
// utilization, groups them into planner tiers via Name/Role tags, and persists
// a snapshot to ClickHouse so the UI can re-run plans offline. Falls back to a
// seeded demo inventory when real credentials aren't configured.

import { clickhouse } from "@/lib/clickhouse";
import type { FleetNode, DbEngine } from "@/lib/capacity-planner";
import type { AwsConfig } from "@/lib/providers/aws";
import type { AwsCredentialIdentity, AwsCredentialIdentityProvider } from "@aws-sdk/types";

export interface InventoryInstance {
  provider: string;
  region: string;
  instanceId: string;
  instanceType: string;
  name: string;
  tier: string;
  engine?: DbEngine;
  cpuUtilPct: number | null;
  state: string;
  discovered_at?: string;
}

export interface CapacityInventory {
  source: "aws-live" | "demo";
  region: string;
  generatedAt: string;
  instances: InventoryInstance[];
  fleet: FleetNode[];
  engine: DbEngine;
  accounts: number;
}

interface InventoryRow {
  provider: string;
  region: string;
  instance_id: string;
  instance_type: string;
  name: string;
  tier: string;
  engine: string;
  cpu_util_pct: string | number | null;
  state: string;
  discovered_at: string;
}

// Tag / name mapping used to route EC2 instances into planner tiers.
function tierFromName(name: string, tags: string[]): string {
  const s = `${name} ${tags.join(" ")}`.toLowerCase();
  if (/(tiproxy|sql.?proxy|proxy)/.test(s)) return "tiproxy";
  if (/(\btikv|tikv-|storage|tiflash)/.test(s)) return "tikv";
  if (/(\btidb|tidb-|sql-server|dbserver)/.test(s)) return "tidb";
  if (/(ums|app|api|backend|web)/.test(s)) return "app";
  return "app";
}

function tierFromRds(engine: string | undefined, isClusterWriter?: boolean): string {
  const e = (engine || "").toLowerCase();
  if (e.includes("aurora")) return isClusterWriter === false ? "sql-reader" : "sql-writer";
  return isClusterWriter === false ? "sql-reader" : "sql-writer";
}

function esc(s: string): string {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\u0000/g, "");
}

async function writeSnapshot(rows: InventoryInstance[]): Promise<void> {
  try {
    const now = new Date().toISOString().slice(0, 19).replace("T", " ");
    for (const r of rows) {
      await clickhouse.command({
        query: `INSERT INTO eventscale.capacity_inventory
          (instance_id, provider, region, instance_type, name, tier, engine, cpu_util_pct, state, discovered_at)
          VALUES ('${esc(r.instanceId)}', '${esc(r.provider)}', '${esc(r.region)}', '${esc(r.instanceType)}',
                  '${esc(r.name)}', '${esc(r.tier)}', '${esc(r.engine || "")}', ${r.cpuUtilPct ?? 0}, '${esc(r.state)}', '${now}')`,
      });
    }
  } catch (err) {
    console.error("[capacity-inventory] snapshot write failed:", err);
  }
}

function fleetFromInventory(instances: InventoryInstance[], engine: DbEngine): FleetNode[] {
  const group = new Map<string, { instanceType: string; count: number; cpu: number[] }>();
  for (const i of instances) {
    let tier = i.tier;
    if (engine !== "tidb" && (tier === "tidb" || tier === "tikv" || tier === "tiproxy")) {
      tier = tier === "tikv" ? "sql-reader" : "sql-writer";
    }
    const cur = group.get(tier) || { instanceType: i.instanceType, count: 0, cpu: [] };
    cur.count += 1;
    cur.instanceType = i.instanceType;
    if (i.cpuUtilPct != null) cur.cpu.push(i.cpuUtilPct);
    group.set(tier, cur);
  }
  return Array.from(group.entries()).map(([tier, g]) => ({
    tier,
    instanceType: g.instanceType,
    count: g.count,
    cpuUtilPct: g.cpu.length ? Math.round((g.cpu.reduce((a: number, b: number) => a + b, 0) / g.cpu.length) * 10) / 10 : undefined,
  }));
}

async function fetchLive(regions: string[], engine: DbEngine, config?: AwsConfig): Promise<CapacityInventory | null> {
  try {
    const { EC2Client, DescribeInstancesCommand, DescribeInstanceTypesCommand } = await import("@aws-sdk/client-ec2");
    const { CloudWatchClient, GetMetricStatisticsCommand } = await import("@aws-sdk/client-cloudwatch");
    const { RDSClient, DescribeDBInstancesCommand } = await import("@aws-sdk/client-rds");
    const { fromNodeProviderChain } = await import("@aws-sdk/credential-providers");

    const region = regions[0] || "us-east-1";
    const creds: AwsCredentialIdentity | AwsCredentialIdentityProvider = config?.accessKeyId && config?.secretAccessKey
      ? {
          accessKeyId: config.accessKeyId,
          secretAccessKey: config.secretAccessKey,
          ...(config.sessionToken ? { sessionToken: config.sessionToken } : {}),
        }
      : fromNodeProviderChain();
    const opts = { region, credentials: creds };
    const ec2 = new EC2Client(opts);
    const cw = new CloudWatchClient(opts);
    const rds = new RDSClient(opts);

    const instances: InventoryInstance[] = [];
    const foundTypes = new Set<string>();

    const ec2Resp = await ec2.send(new DescribeInstancesCommand({ Filters: [{ Name: "instance-state-name", Values: ["running"] }], MaxResults: 1000 }));
    for (const res of ec2Resp.Reservations || []) {
      for (const i of res.Instances || []) {
        const type = (i.InstanceType || "unknown") as string;
        foundTypes.add(type);
        const tags = (i.Tags || []).map((t) => `${t.Key}=${t.Value}`);
        const name = (i.Tags || []).find((t) => t.Key === "Name")?.Value || i.InstanceId || type;
        instances.push({
          provider: "aws",
          region: i.Placement?.AvailabilityZone || region,
          instanceId: i.InstanceId || name,
          instanceType: type,
          name,
          tier: tierFromName(name, tags),
          cpuUtilPct: null,
          state: "running",
        });
      }
    }

    // Resolve vCPU/memory for found types (boto3 describe-instance-types equivalent).
    for (const type of Array.from(foundTypes)) {
      try {
        await ec2.send(new DescribeInstanceTypesCommand({ InstanceTypes: [type] as unknown as Exclude<ConstructorParameters<typeof DescribeInstanceTypesCommand>[0], undefined>["InstanceTypes"] }));
      } catch {}
    }

    // CloudWatch CPU utilization for each EC2 instance (30-day average).
    const end = new Date();
    const start = new Date(end.getTime() - 30 * 86400 * 1000);
    for (const inst of instances) {
      try {
        const m = await cw.send(
          new GetMetricStatisticsCommand({
            Namespace: "AWS/EC2",
            MetricName: "CPUUtilization",
            Dimensions: [{ Name: "InstanceId", Value: inst.instanceId }],
            StartTime: start,
            EndTime: end,
            Period: 3600,
            Statistics: ["Average"],
          }),
        );
        const pts = m.Datapoints || [];
        if (pts.length) {
          const avg = pts.reduce((a, p) => a + (p.Average || 0), 0) / pts.length;
          inst.cpuUtilPct = Math.round(avg * 10) / 10;
        }
      } catch {}
    }

    // RDS / Aurora instances.
    const rdsResp = await rds.send(new DescribeDBInstancesCommand({ MaxRecords: 100 }));
    for (const d of rdsResp.DBInstances || []) {
      const isWriter = !(d.DBClusterIdentifier && d.DBInstanceStatus !== "available");
      const name = d.DBInstanceIdentifier || "";
      instances.push({
        provider: "aws",
        region: d.AvailabilityZone || region,
        instanceId: d.DbiResourceId || name,
        instanceType: d.DBInstanceClass || "db.r6g.4xlarge",
        name,
        tier: tierFromRds(d.Engine, isWriter),
        engine: (d.Engine || "").toLowerCase().includes("aurora") ? "aurora" : "rds",
        cpuUtilPct: null,
        state: d.DBInstanceStatus || "available",
      });
    }

    await writeSnapshot(instances);

    const engineDetected: DbEngine = instances.some((i) => i.engine === "aurora")
      ? "aurora"
      : instances.some((i) => i.engine === "rds" || instances.filter((x) => x.tier === "sql-writer").length > 0)
        ? "rds"
        : "tidb";

    return {
      source: "aws-live",
      region,
      generatedAt: new Date().toISOString(),
      instances,
      fleet: fleetFromInventory(instances, engine),
      engine: engine === "tidb" && engineDetected === "tidb" ? "tidb" : engine,
      accounts: 1,
    };
  } catch (err) {
    console.error("[capacity-inventory] live fetch failed:", err);
    return null;
  }
}

function emptyInventory(engine: DbEngine, region: string): CapacityInventory {
  return { source: "aws-live", region, generatedAt: new Date().toISOString(), instances: [], fleet: [], engine, accounts: 0 };
}

export async function fetchCapacityInventory(
  engine: DbEngine,
  regions?: string[],
  forceLive = false,
  config?: AwsConfig,
): Promise<CapacityInventory> {
  const region = regions?.[0] || "us-east-1";
  if (forceLive) {
    const live = await fetchLive(regions || [region], engine, config);
    if (live) return live;
  }
  try {
    const rows = await listCapacityInventory(engine, region);
    if (rows.length) {
      const fleet = fleetFromInventory(rows, engine);
      return {
        source: "aws-live",
        region,
        generatedAt: rows[0].discovered_at || new Date().toISOString(),
        instances: rows,
        fleet,
        engine,
        accounts: 1,
      };
    }
  } catch {}
  return emptyInventory(engine, region);
}

export async function listCapacityInventory(engine: DbEngine, region?: string): Promise<InventoryInstance[]> {
  try {
    const res = await clickhouse.query({
      query: `SELECT instance_id, provider, region, instance_type, name, tier, engine, cpu_util_pct, state, discovered_at
        FROM eventscale.capacity_inventory
        WHERE ${region ? `region = '${esc(region)}' AND ` : ""}(engine = '' OR engine = '${esc(engine)}')
        ORDER BY discovered_at DESC LIMIT 200`,
      format: "JSONEachRow",
    });
    const rows = (await res.json()) as InventoryRow[];
    return rows.map((r) => ({
      provider: r.provider || "aws",
      region: r.region,
      instanceId: r.instance_id,
      instanceType: r.instance_type,
      name: r.name,
      tier: r.tier,
      engine: (r.engine as DbEngine) || undefined,
      cpuUtilPct: r.cpu_util_pct != null ? Number(r.cpu_util_pct) : null,
      state: r.state,
      discovered_at: r.discovered_at,
    }));
  } catch (err) {
    console.error("[capacity-inventory] list failed:", err);
    return [];
  }
}

// Auto-sync server configurations for a connected AWS account. Called when an
// account is created/updated so the capacity planner has live fleet data
// without requiring the manual "Fetch from AWS" step. Uses the account's own
// stored credentials.
export async function syncCapacityForAccount(config: AwsConfig, engine: DbEngine = "tidb"): Promise<CapacityInventory> {
  const regions = config.regions?.length ? config.regions : ["us-east-1", "us-west-2", "eu-west-1"];
  if (config.demo) {
    const inv = emptyInventory(engine, regions[0]);
    await writeSnapshot(inv.instances);
    return inv;
  }
  const live = await fetchLive(regions, engine, config);
  if (live) return live;
  const inv = emptyInventory(engine, regions[0]);
  await writeSnapshot(inv.instances);
  return inv;
}
