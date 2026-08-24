// AWS integration. Uses AWS SDK v3 when real credentials are configured,
// otherwise returns seeded demo assets / cost series.

import { hourlyResourceCost, MockAsset } from "@/lib/mock";
import { isMockEnabled } from "@/lib/mock-mode";

export interface AwsConfig {
  demo?: boolean;
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  roleArn?: string;
  regions?: string[];
  accountLabel?: string;
}

export function isAwsConfigured(config: AwsConfig): boolean {
  return !config?.demo && !!(config?.accessKeyId && config?.secretAccessKey);
}

async function makeClient<T>(ctor: new (opts: Record<string, unknown>) => T, config: AwsConfig): Promise<T> {
  const { fromNodeProviderChain } = await import("@aws-sdk/credential-providers");
  const opts: Record<string, unknown> = { region: config.regions?.[0] || "us-east-1" };
  if (config.accessKeyId && config.secretAccessKey) {
    opts.credentials = {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      ...(config.sessionToken ? { sessionToken: config.sessionToken } : {}),
    };
  } else {
    opts.credentials = fromNodeProviderChain();
  }
  if (config.roleArn) {
    opts.credentials = { roleArn: config.roleArn, ...(opts.credentials as Record<string, unknown>) };
  }
  return new ctor(opts);
}

export async function scrapeAws(config: AwsConfig): Promise<MockAsset[]> {
  if (!isAwsConfigured(config)) {
    return [];
  }

  const assets: MockAsset[] = [];
  const regions = config.regions?.length
    ? config.regions
    : ["us-east-1", "us-west-2", "eu-west-1"];

  const push = (service: string, region: string, resourceId: string, name: string, type: string, metadata: Record<string, unknown>, cost: number) =>
    assets.push({ service, resourceId, region, name, resourceType: type, metadata, estMonthlyCost: Math.round(cost * 100) / 100 });

  // Scrape all regions concurrently (each region makes ~8 AWS service calls).
  await Promise.all(
    regions.map(async (region) => {
      const regionCfg = { ...config, regions: [region] };
      try {
        const { EC2Client, DescribeInstancesCommand } = await import("@aws-sdk/client-ec2");
        const ec2 = await makeClient(EC2Client, regionCfg);
        const instances = await ec2.send(new DescribeInstancesCommand({ MaxResults: 100 }));
        const res = (instances.Reservations || []).flatMap((r) => r.Instances || []);
        res.forEach((i) => {
          const type = i.InstanceType as string;
          const cost = (i.State?.Name === "running" ? 0.05 : 0.001) * 730;
          push("AmazonEC2", region, i.InstanceId!, i.Tags?.find((t) => t.Key === "Name")?.Value || i.InstanceId!, type, { instance_type: type, state: i.State?.Name }, cost);
        });
      } catch {}
      try {
        const { S3Client, ListBucketsCommand } = await import("@aws-sdk/client-s3");
        const s3 = await makeClient(S3Client, regionCfg);
        const buckets = await s3.send(new ListBucketsCommand({}));
        (buckets.Buckets || []).forEach((b) =>
          push("AmazonS3", region, b.Name!, b.Name!, "Bucket", { storage_gb: 0 }, 0.05 * 730)
        );
      } catch {}
      try {
        const { RDSClient, DescribeDBInstancesCommand } = await import("@aws-sdk/client-rds");
        const rds = await makeClient(RDSClient, regionCfg);
        const dbs = await rds.send(new DescribeDBInstancesCommand({ MaxRecords: 100 }));
        (dbs.DBInstances || []).forEach((d) =>
          push("AmazonRDS", region, d.DBInstanceIdentifier!, d.DBInstanceIdentifier!, d.DBInstanceClass!, { engine: d.Engine, multi_az: d.MultiAZ }, 0.1 * 730)
        );
      } catch {}
      try {
        const { LambdaClient, ListFunctionsCommand } = await import("@aws-sdk/client-lambda");
        const lambda = await makeClient(LambdaClient, regionCfg);
        const fns = await lambda.send(new ListFunctionsCommand({ MaxItems: 100 }));
        (fns.Functions || []).forEach((f) =>
          push("AWSLambda", region, f.FunctionName!, f.FunctionName!, "Function", { runtime: f.Runtime, memory: f.MemorySize }, 0.02 * 730)
        );
      } catch {}
      try {
        const { DynamoDBClient, ListTablesCommand } = await import("@aws-sdk/client-dynamodb");
        const ddb = await makeClient(DynamoDBClient, regionCfg);
        const tables = await ddb.send(new ListTablesCommand({ Limit: 100 }));
        (tables.TableNames || []).forEach((t) =>
          push("AmazonDynamoDB", region, t, t, "Table", {}, 0.1 * 730)
        );
      } catch {}
      try {
        const { ECSClient, ListClustersCommand } = await import("@aws-sdk/client-ecs");
        const ecs = await makeClient(ECSClient, regionCfg);
        const clusters = await ecs.send(new ListClustersCommand({ maxResults: 100 }));
        (clusters.clusterArns || []).forEach((c) => {
          const name = c.split("/").pop()!;
          push("AmazonECS", region, name, name, "Cluster", {}, 0.05 * 730);
        });
      } catch {}
      try {
        const { ElasticLoadBalancingV2Client, DescribeLoadBalancersCommand } = await import("@aws-sdk/client-elastic-load-balancing-v2");
        const elb = await makeClient(ElasticLoadBalancingV2Client, regionCfg);
        const lbs = await elb.send(new DescribeLoadBalancersCommand({ PageSize: 100 }));
        (lbs.LoadBalancers || []).forEach((lb) =>
          push("AmazonElasticLoadBalancing", region, lb.LoadBalancerName!, lb.LoadBalancerName!, lb.Type!, { scheme: lb.Scheme }, 0.03 * 730)
        );
      } catch {}
      try {
        const { CloudWatchClient, ListMetricsCommand } = await import("@aws-sdk/client-cloudwatch");
        const cw = await makeClient(CloudWatchClient, regionCfg);
        const metrics = await cw.send(new ListMetricsCommand({ Namespace: "AWS/EC2" }));
        (metrics.Metrics || []).forEach((m, i) => {
          if (i < 20) push("AmazonCloudWatch", region, "alarm-" + m.MetricName + "-" + i, m.MetricName + " alarm", "Alarm", {}, 0.002 * 730);
        });
      } catch {}
    })
  );

  try {
    const { Route53Client, ListHostedZonesCommand } = await import("@aws-sdk/client-route-53");
    const r53 = await makeClient(Route53Client, config);
    const zones = await r53.send(new ListHostedZonesCommand({ MaxItems: 100 }));
    (zones.HostedZones || []).forEach((z) =>
      push("AmazonRoute53", "global", z.Id!.replace("/hostedzone/", ""), z.Name!.replace(/\.$/, ""), "HostedZone", {}, 0.02 * 730)
    );
  } catch {}

  try {
    const { SNSClient, ListTopicsCommand } = await import("@aws-sdk/client-sns");
    const sns = await makeClient(SNSClient, config);
    const topics = await sns.send(new ListTopicsCommand({}));
    (topics.Topics || []).forEach((t, i) =>
      push("AmazonSNS", "us-east-1", "sns-" + i, "sns-topic-" + i, "Topic", {}, 0.005 * 730)
    );
  } catch {}

  try {
    const { STSClient, GetCallerIdentityCommand } = await import("@aws-sdk/client-sts");
    const sts = await makeClient(STSClient, config);
    const identity = await sts.send(new GetCallerIdentityCommand({}));
    if (identity.Account) config.accountLabel = config.accountLabel || "AWS " + identity.Account;
  } catch {}

  return assets;
}

// ---- Cost Explorer ----

export interface CostQuery {
  start: string; // YYYY-MM-DD
  end: string; // YYYY-MM-DD (exclusive)
  granularity: "DAILY" | "MONTHLY";
  metric: "UnblendedCost" | "AmortizedCost";
  groupBy?: { key: string; value?: string };
}

// Cost per service+region, used to populate the resource_cost ledger.
// Supports both HOURLY (past 14 days) and DAILY (up to 14 months) granularity.
export async function fetchAwsCostByServiceRegion(
  config: AwsConfig,
  days = 90,
  granularity: "DAILY" | "HOURLY" = days <= 14 ? "HOURLY" : "DAILY"
): Promise<Array<{ date: string; service: string; region: string; amount: number }>> {
  if (!isAwsConfigured(config)) return [];
  const end = todayStr();
  const start = addDays(end, -days);
  const out: Array<{ date: string; service: string; region: string; amount: number }> = [];
  try {
    const { CostExplorerClient, GetCostAndUsageCommand } = await import("@aws-sdk/client-cost-explorer");
    const ce = await makeClient(CostExplorerClient, config);
    let nextToken: string | undefined;

    const timePeriod = granularity === "HOURLY"
      ? { Start: start + "T00:00:00Z", End: end + "T00:00:00Z" }
      : { Start: start, End: end };

    do {
      const resp = await ce.send(
        new GetCostAndUsageCommand({
          TimePeriod: timePeriod,
          Granularity: granularity,
          Metrics: ["AmortizedCost"],
          GroupBy: [
            { Type: "DIMENSION", Key: "SERVICE" },
            { Type: "DIMENSION", Key: "REGION" },
          ],
          NextPageToken: nextToken,
        })
      );
      for (const r of resp.ResultsByTime || []) {
        const timeStart = r.TimePeriod?.Start || start;
        const dateStr = timeStart.includes("T") ? timeStart.replace("T", " ").replace("Z", "") : timeStart;
        for (const g of r.Groups || []) {
          const amount = g.Metrics?.AmortizedCost?.Amount ? parseFloat(g.Metrics.AmortizedCost.Amount) : 0;
          if (!amount) continue;
          const [service = "unknown", region = "global"] = (g.Keys || ["unknown"]).join(" | ").split(" | ");
          out.push({ date: dateStr, service, region: region || "global", amount });
        }
      }
      nextToken = resp.NextPageToken;
    } while (nextToken);
    return out;
  } catch (err) {
    if (granularity === "HOURLY") {
      console.warn("[aws] Cost Explorer HOURLY query failed, falling back to DAILY:", err instanceof Error ? err.message : err);
      return fetchAwsCostByServiceRegion(config, days, "DAILY");
    }
    console.error("[aws] Cost Explorer service/region ingest failed:", err instanceof Error ? err.message : err);
    return out;
  }
}


export async function fetchAwsCost(
  config: AwsConfig,
  query: CostQuery
): Promise<Array<{ date: string; amount: number; group?: string }>> {
  const out: Array<{ date: string; amount: number; group?: string }> = [];
  const days = Math.max(1, Math.round((new Date(query.end).getTime() - new Date(query.start).getTime()) / 86400000));
  const dailyAvg = config.accountLabel ? hashAvg(config.accountLabel) : 4200;

  if (!isAwsConfigured(config)) {
    return [];
  }

  try {
    const { CostExplorerClient, GetCostAndUsageCommand } = await import("@aws-sdk/client-cost-explorer");
    const ce = await makeClient(CostExplorerClient, config);
    let nextToken: string | undefined;
    do {
      const resp = await ce.send(
        new GetCostAndUsageCommand({
          TimePeriod: { Start: query.start, End: query.end },
          Granularity: query.granularity,
          Metrics: [query.metric],
          GroupBy: query.groupBy
            ? [{ Type: "DIMENSION", Key: query.groupBy.key }]
            : undefined,
          NextPageToken: nextToken,
        })
      );
      (resp.ResultsByTime || []).forEach((r) => {
        const groups = r.Groups || [{ Keys: ["total"], Metrics: r.Total || {} }];
        groups.forEach((g) => {
          const metric = g.Metrics?.[query.metric] || {};
          const amount = metric.Amount ? parseFloat(metric.Amount) : 0;
          out.push({ date: r.TimePeriod!.Start!, amount, group: g.Keys?.[0] });
        });
      });
      nextToken = resp.NextPageToken;
    } while (nextToken);
    return out;
  } catch (err) {
    console.error("[aws] Cost Explorer failed:", err);
    return [];
  }
}

export async function fetchAwsCostForecast(config: AwsConfig, days = 30): Promise<Array<{ date: string; amount: number }>> {
  if (isAwsConfigured(config)) {
    try {
      const { CostExplorerClient, GetCostForecastCommand } = await import("@aws-sdk/client-cost-explorer");
      const ce = await makeClient(CostExplorerClient, config);
      const resp = await ce.send(
        new GetCostForecastCommand({
          TimePeriod: { Start: todayStr(), End: addDays(todayStr(), days) },
          Granularity: "DAILY",
          Metric: "AMORTIZED_COST",
        })
      );
      return (resp.ForecastResultsByTime || []).map((r) => ({
        date: r.TimePeriod!.Start!,
        amount: r.MeanValue ? parseFloat(r.MeanValue) : 0,
      }));
    } catch {
      console.error("[aws] Cost Explorer forecast failed");
    }
  }
  return [];
}

export function hashAvg(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return 2600 + (h >>> 0) % 3800;
}

function todayStr(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDays(date: string, n: number): string {
  const d = new Date(date);
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}

// ---- Shared helpers used by cost engine ----

export async function resourceHourlyCost(
  config: AwsConfig,
  resourceId: string,
  dailyAvg: number,
  hours: number
): Promise<Array<{ time: string; current: number; previous: number; change: number }>> {
  if (!isMockEnabled()) return [];
  const seed = (config.accountLabel || "aws") + ":" + resourceId;
  const now = Date.now();
  const start = now - hours * 3600000;
  const out = [];
  for (let i = 0; i < hours; i++) {
    const t = start + i * 3600000;
    const idx = Math.floor(t / 3600000);
    const current = hourlyResourceCost(seed, idx, dailyAvg);
    const prev = hourlyResourceCost(seed, idx - 24, dailyAvg);
    out.push({
      time: new Date(t).toISOString(),
      current: Math.round(current * 100) / 100,
      previous: Math.round(prev * 100) / 100,
      change: Math.round(((current - prev) / (prev || 1)) * 1000) / 10,
    });
  }
  return out;
}
