// AWS integration. Uses AWS SDK v3 when real credentials are configured,
// otherwise returns seeded demo assets / cost series.

import { hourlyResourceCost, MockAsset } from "@/lib/mock";
import { isMockEnabled } from "@/lib/mock-mode";
import { hourlyRateFor, hoursInMonth } from "@/lib/instance-catalog";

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

  // Every monthly estimate below is hourlyRate * the real hour count of the
  // current calendar month (672/696/720/744) — never a flat 730.
  const monthHours = hoursInMonth();
  const monthly = (hourlyRate: number) => hourlyRate * monthHours;

  const push = (service: string, region: string, resourceId: string, name: string, type: string, metadata: Record<string, unknown>, cost: number) =>
    assets.push({ service, resourceId, region, name, resourceType: type, metadata, estMonthlyCost: Math.round(cost * 100) / 100 });

  // Scrape all regions concurrently (each region makes ~8 AWS service calls).
  await Promise.all(
    regions.map(async (region) => {
      const regionCfg = { ...config, regions: [region] };
      // Collect EC2 and RDS instance IDs first so we can batch-fetch
      // CPUUtilization from CloudWatch in a single GetMetricData call.
      type Ec2Item = { id: string; name: string; type: string; state: string; cost: number };
      type RdsItem = { id: string; name: string; cls: string; meta: Record<string, unknown>; cost: number };
      const ec2Items: Ec2Item[] = [];
      const rdsItems: RdsItem[] = [];

      try {
        const { EC2Client, DescribeInstancesCommand } = await import("@aws-sdk/client-ec2");
        const ec2 = await makeClient(EC2Client, regionCfg);
        const instances = await ec2.send(new DescribeInstancesCommand({ MaxResults: 100 }));
        const res = (instances.Reservations || []).flatMap((r) => r.Instances || []);
        res.forEach((i) => {
          const type = i.InstanceType as string;
          const rate = i.State?.Name === "running" ? hourlyRateFor(type) ?? 0.05 : 0.001;
          ec2Items.push({ id: i.InstanceId!, name: i.Tags?.find((t) => t.Key === "Name")?.Value || i.InstanceId!, type, state: i.State?.Name || "unknown", cost: monthly(rate) });
        });
      } catch {}

      try {
        const { S3Client, ListBucketsCommand } = await import("@aws-sdk/client-s3");
        const s3 = await makeClient(S3Client, regionCfg);
        const buckets = await s3.send(new ListBucketsCommand({}));
        (buckets.Buckets || []).forEach((b) =>
          push("AmazonS3", region, b.Name!, b.Name!, "Bucket", { storage_gb: 0 }, monthly(0.05))
        );
      } catch {}

      try {
        const { RDSClient, DescribeDBInstancesCommand } = await import("@aws-sdk/client-rds");
        const rds = await makeClient(RDSClient, regionCfg);
        const dbs = await rds.send(new DescribeDBInstancesCommand({ MaxRecords: 100 }));
        (dbs.DBInstances || []).forEach((d) => {
          const cls = d.DBInstanceClass!;
          const rate = (hourlyRateFor(cls) ?? 0.1) * (d.MultiAZ ? 2 : 1);
          rdsItems.push({ id: d.DBInstanceIdentifier!, name: d.DBInstanceIdentifier!, cls, meta: { engine: d.Engine, multi_az: d.MultiAZ }, cost: monthly(rate) });
        });
      } catch {}

      // Batch-fetch 7-day average CPUUtilization for EC2 + RDS in one call.
      const utilMap = new Map<string, number>();
      if (ec2Items.length > 0 || rdsItems.length > 0) {
        try {
          const { CloudWatchClient, GetMetricDataCommand } = await import("@aws-sdk/client-cloudwatch");
          const cw = await makeClient(CloudWatchClient, regionCfg);
          const endTime = new Date();
          const startTime = new Date(endTime.getTime() - 7 * 86400000);
          const queries = [
            ...ec2Items.map((inst, i) => ({
              Id: `ec2_${i}`,
              MetricStat: { Metric: { Namespace: "AWS/EC2", MetricName: "CPUUtilization", Dimensions: [{ Name: "InstanceId", Value: inst.id }] }, Period: 86400, Stat: "Average" },
              ReturnData: true,
            })),
            ...rdsItems.map((inst, i) => ({
              Id: `rds_${i}`,
              MetricStat: { Metric: { Namespace: "AWS/RDS", MetricName: "CPUUtilization", Dimensions: [{ Name: "DBInstanceIdentifier", Value: inst.id }] }, Period: 86400, Stat: "Average" },
              ReturnData: true,
            })),
          ];
          // GetMetricData max 500 per call
          for (let qi = 0; qi < queries.length; qi += 500) {
            const result = await cw.send(new GetMetricDataCommand({ MetricDataQueries: queries.slice(qi, qi + 500), StartTime: startTime, EndTime: endTime }));
            for (const r of result.MetricDataResults || []) {
              const isEc2 = r.Id!.startsWith("ec2_");
              const idx = Number(r.Id!.replace("ec2_", "").replace("rds_", ""));
              const resourceId = isEc2 ? ec2Items[idx]?.id : rdsItems[idx]?.id;
              if (!resourceId) continue;
              const vals = r.Values || [];
              if (vals.length > 0) utilMap.set(resourceId, Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10);
            }
          }
        } catch {}
      }

      // Push EC2 and RDS with real cpu_util from CloudWatch (0 if unavailable)
      for (const inst of ec2Items) {
        push("AmazonEC2", region, inst.id, inst.name, inst.type, { instance_type: inst.type, state: inst.state, cpu_util: utilMap.get(inst.id) ?? 0 }, inst.cost);
      }
      for (const inst of rdsItems) {
        push("AmazonRDS", region, inst.id, inst.name, inst.cls, { ...inst.meta, cpu_util: utilMap.get(inst.id) ?? 0 }, inst.cost);
      }

      try {
        const { LambdaClient, ListFunctionsCommand } = await import("@aws-sdk/client-lambda");
        const lambda = await makeClient(LambdaClient, regionCfg);
        const fns = await lambda.send(new ListFunctionsCommand({ MaxItems: 100 }));
        (fns.Functions || []).forEach((f) =>
          push("AWSLambda", region, f.FunctionName!, f.FunctionName!, "Function", { runtime: f.Runtime, memory: f.MemorySize }, monthly(0.02))
        );
      } catch {}
      try {
        const { DynamoDBClient, ListTablesCommand } = await import("@aws-sdk/client-dynamodb");
        const ddb = await makeClient(DynamoDBClient, regionCfg);
        const tables = await ddb.send(new ListTablesCommand({ Limit: 100 }));
        (tables.TableNames || []).forEach((t) =>
          push("AmazonDynamoDB", region, t, t, "Table", {}, monthly(0.1))
        );
      } catch {}
      try {
        const { ECSClient, ListClustersCommand } = await import("@aws-sdk/client-ecs");
        const ecs = await makeClient(ECSClient, regionCfg);
        const clusters = await ecs.send(new ListClustersCommand({ maxResults: 100 }));
        (clusters.clusterArns || []).forEach((c) => {
          const name = c.split("/").pop()!;
          push("AmazonECS", region, name, name, "Cluster", {}, monthly(0.05));
        });
      } catch {}
      try {
        const { ElasticLoadBalancingV2Client, DescribeLoadBalancersCommand } = await import("@aws-sdk/client-elastic-load-balancing-v2");
        const elb = await makeClient(ElasticLoadBalancingV2Client, regionCfg);
        const lbs = await elb.send(new DescribeLoadBalancersCommand({ PageSize: 100 }));
        (lbs.LoadBalancers || []).forEach((lb) =>
          push("AmazonElasticLoadBalancing", region, lb.LoadBalancerName!, lb.LoadBalancerName!, lb.Type!, { scheme: lb.Scheme }, monthly(0.03))
        );
      } catch {}
    })
  );

  try {
    const { Route53Client, ListHostedZonesCommand } = await import("@aws-sdk/client-route-53");
    const r53 = await makeClient(Route53Client, config);
    const zones = await r53.send(new ListHostedZonesCommand({ MaxItems: 100 }));
    (zones.HostedZones || []).forEach((z) =>
      push("AmazonRoute53", "global", z.Id!.replace("/hostedzone/", ""), z.Name!.replace(/\.$/, ""), "HostedZone", {}, monthly(0.02))
    );
  } catch {}

  try {
    const { SNSClient, ListTopicsCommand } = await import("@aws-sdk/client-sns");
    const sns = await makeClient(SNSClient, config);
    const topics = await sns.send(new ListTopicsCommand({}));
    (topics.Topics || []).forEach((t, i) =>
      push("AmazonSNS", "us-east-1", "sns-" + i, "sns-topic-" + i, "Topic", {}, monthly(0.005))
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

// ---- Reserved Instance / Savings Plan coverage, utilization & recommendations ----

export interface CommitmentUtilization {
  utilizationPct: number;
  totalCommitment: number;
  usedCommitment: number;
  unusedCommitment: number;
  netSavings: number;
}

export interface CommitmentCoverage {
  coveragePct: number;
  onDemandCost: number;
  coveredCost: number;
}

export async function fetchSavingsPlansUtilization(config: AwsConfig, days = 30): Promise<CommitmentUtilization | null> {
  if (!isAwsConfigured(config)) return null;
  try {
    const { CostExplorerClient, GetSavingsPlansUtilizationCommand } = await import("@aws-sdk/client-cost-explorer");
    const ce = await makeClient(CostExplorerClient, config);
    const end = todayStr();
    const start = addDays(end, -days);
    const resp = await ce.send(new GetSavingsPlansUtilizationCommand({ TimePeriod: { Start: start, End: end } }));
    const u = resp.Total?.Utilization;
    const s = resp.Total?.Savings;
    return {
      utilizationPct: Number(u?.UtilizationPercentage) || 0,
      totalCommitment: Number(u?.TotalCommitment) || 0,
      usedCommitment: Number(u?.UsedCommitment) || 0,
      unusedCommitment: Number(u?.UnusedCommitment) || 0,
      netSavings: Number(s?.NetSavings) || 0,
    };
  } catch (err) {
    console.error("[aws] Savings Plans utilization failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

export async function fetchSavingsPlansCoverage(config: AwsConfig, days = 30): Promise<CommitmentCoverage | null> {
  if (!isAwsConfigured(config)) return null;
  try {
    const { CostExplorerClient, GetSavingsPlansCoverageCommand } = await import("@aws-sdk/client-cost-explorer");
    const ce = await makeClient(CostExplorerClient, config);
    const end = todayStr();
    const start = addDays(end, -days);
    const resp = await ce.send(new GetSavingsPlansCoverageCommand({ TimePeriod: { Start: start, End: end } }));
    let onDemand = 0;
    let covered = 0;
    for (const r of resp.SavingsPlansCoverages || []) {
      onDemand += Number(r.Coverage?.OnDemandCost) || 0;
      covered += Number(r.Coverage?.SpendCoveredBySavingsPlans) || 0;
    }
    const total = onDemand + covered;
    return { coveragePct: total ? (covered / total) * 100 : 0, onDemandCost: onDemand, coveredCost: covered };
  } catch (err) {
    console.error("[aws] Savings Plans coverage failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

export async function fetchReservationUtilization(config: AwsConfig, days = 30): Promise<CommitmentUtilization | null> {
  if (!isAwsConfigured(config)) return null;
  try {
    const { CostExplorerClient, GetReservationUtilizationCommand } = await import("@aws-sdk/client-cost-explorer");
    const ce = await makeClient(CostExplorerClient, config);
    const end = todayStr();
    const start = addDays(end, -days);
    const resp = await ce.send(new GetReservationUtilizationCommand({ TimePeriod: { Start: start, End: end } }));
    const t = resp.Total;
    return {
      utilizationPct: Number(t?.UtilizationPercentage) || 0,
      totalCommitment: Number(t?.PurchasedHours) || 0,
      usedCommitment: Number(t?.TotalActualHours) || 0,
      unusedCommitment: Number(t?.UnusedHours) || 0,
      netSavings: Number(t?.NetRISavings) || 0,
    };
  } catch (err) {
    console.error("[aws] Reservation utilization failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

export async function fetchReservationCoverage(config: AwsConfig, days = 30): Promise<CommitmentCoverage | null> {
  if (!isAwsConfigured(config)) return null;
  try {
    const { CostExplorerClient, GetReservationCoverageCommand } = await import("@aws-sdk/client-cost-explorer");
    const ce = await makeClient(CostExplorerClient, config);
    const end = todayStr();
    const start = addDays(end, -days);
    const resp = await ce.send(new GetReservationCoverageCommand({ TimePeriod: { Start: start, End: end } }));
    const onDemand = Number(resp.Total?.CoverageCost?.OnDemandCost) || 0;
    const pct = Number(resp.Total?.CoverageHours?.CoverageHoursPercentage) || 0;
    return { coveragePct: pct, onDemandCost: onDemand, coveredCost: 0 };
  } catch (err) {
    console.error("[aws] Reservation coverage failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

export interface CommitmentRecommendation {
  commitmentType: "savings-plan" | "reservation";
  service: string;
  paymentOption: string;
  term: string;
  recommendedHourlyCommitment: number;
  estimatedMonthlySavings: number;
  estimatedSavingsPct: number;
  upfrontCost: number;
  currentOnDemandSpend: number;
}

// Compute Savings Plans cover EC2/Fargate/Lambda usage across the account —
// the broadest, safest recommendation type (no instance-family lock-in).
export async function fetchSavingsPlansRecommendation(config: AwsConfig): Promise<CommitmentRecommendation | null> {
  if (!isAwsConfigured(config)) return null;
  try {
    const { CostExplorerClient, GetSavingsPlansPurchaseRecommendationCommand } = await import("@aws-sdk/client-cost-explorer");
    const ce = await makeClient(CostExplorerClient, config);
    const resp = await ce.send(
      new GetSavingsPlansPurchaseRecommendationCommand({
        SavingsPlansType: "COMPUTE_SP",
        TermInYears: "ONE_YEAR",
        PaymentOption: "NO_UPFRONT",
        LookbackPeriodInDays: "THIRTY_DAYS",
      })
    );
    const s = resp.SavingsPlansPurchaseRecommendation?.SavingsPlansPurchaseRecommendationSummary;
    if (!s || !Number(s.HourlyCommitmentToPurchase)) return null;
    return {
      commitmentType: "savings-plan",
      service: "Compute (EC2 / Fargate / Lambda)",
      paymentOption: "No Upfront",
      term: "1 year",
      recommendedHourlyCommitment: Number(s.HourlyCommitmentToPurchase) || 0,
      estimatedMonthlySavings: Number(s.EstimatedMonthlySavingsAmount) || 0,
      estimatedSavingsPct: Number(s.EstimatedSavingsPercentage) || 0,
      upfrontCost: 0,
      currentOnDemandSpend: Number(s.CurrentOnDemandSpend) || 0,
    };
  } catch (err) {
    console.error("[aws] Savings Plans recommendation failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

// Reserved Instance recommendations are per-service (EC2, RDS, ...); the
// caller picks which services to check based on where real spend is.
export async function fetchReservationRecommendation(config: AwsConfig, service: string): Promise<CommitmentRecommendation | null> {
  if (!isAwsConfigured(config)) return null;
  try {
    const { CostExplorerClient, GetReservationPurchaseRecommendationCommand } = await import("@aws-sdk/client-cost-explorer");
    const ce = await makeClient(CostExplorerClient, config);
    const resp = await ce.send(
      new GetReservationPurchaseRecommendationCommand({
        Service: service,
        LookbackPeriodInDays: "THIRTY_DAYS",
        TermInYears: "ONE_YEAR",
        PaymentOption: "NO_UPFRONT",
      })
    );
    const details = (resp.Recommendations || []).flatMap((r) => r.RecommendationDetails || []);
    if (!details.length) return null;
    const monthlySavings = details.reduce((a, d) => a + (Number(d.EstimatedMonthlySavingsAmount) || 0), 0);
    const upfront = details.reduce((a, d) => a + (Number(d.UpfrontCost) || 0), 0);
    const recurring = details.reduce((a, d) => a + (Number(d.RecurringStandardMonthlyCost) || 0), 0);
    const onDemandEquivalent = details.reduce((a, d) => a + (Number(d.EstimatedMonthlyOnDemandCost) || 0), 0);
    if (!onDemandEquivalent && !monthlySavings) return null;
    return {
      commitmentType: "reservation",
      service,
      paymentOption: "No Upfront",
      term: "1 year",
      recommendedHourlyCommitment: Math.round((recurring / hoursInMonth()) * 10000) / 10000,
      estimatedMonthlySavings: monthlySavings,
      estimatedSavingsPct: onDemandEquivalent ? (monthlySavings / onDemandEquivalent) * 100 : 0,
      upfrontCost: upfront,
      currentOnDemandSpend: onDemandEquivalent,
    };
  } catch (err) {
    console.error("[aws] Reservation recommendation (" + service + ") failed:", err instanceof Error ? err.message : err);
    return null;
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
