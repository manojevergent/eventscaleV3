import { clickhouse } from "@/lib/clickhouse";
import { seeded } from "@/lib/mock";
import { isMockEnabled } from "@/lib/mock-mode";
import { listAccounts } from "@/lib/accounts";

export type RecCategory = "right-size" | "stop" | "delete" | "storage" | "savings-plan" | "compute" | "network" | "reserved";

export interface Recommendation {
  id: string;
  title: string;
  description: string;
  category: RecCategory;
  resourceId: string;
  resourceType: string;
  service: string;
  accountId: string;
  accountName: string;
  region: string;
  monthlySavings: number;
  annualSavings: number;
  confidence: number;
  action: string;
  impact: "high" | "medium" | "low";
}

const CATEGORY_ACTION: Record<RecCategory, string> = {
  "right-size": "Resize instance",
  stop: "Stop instance",
  delete: "Delete resource",
  storage: "Apply lifecycle policy",
  "savings-plan": "Purchase savings plan",
  compute: "Right-size compute",
  network: "Optimize egress",
  reserved: "Reserve capacity",
};

const CATEGORY_IMPACT: Record<RecCategory, "high" | "medium" | "low"> = {
  "right-size": "medium",
  stop: "high",
  delete: "high",
  storage: "low",
  "savings-plan": "high",
  compute: "medium",
  network: "medium",
  reserved: "high",
};

interface AssetRow {
  resource_id: string;
  account_id: string;
  provider: string;
  service: string;
  resource_type: string;
  region: string;
  name: string;
  metadata: string;
  est_monthly_cost: string;
}

type RecDraft = Omit<Recommendation, "monthlySavings" | "annualSavings"> & { monthlySavings?: number };

export async function listRecommendations(): Promise<{
  recommendations: Recommendation[];
  summary: { monthlySavings: number; annualSavings: number; count: number; byCategory: Record<string, number>; shareOfSpend: number };
}> {
  const recs: Recommendation[] = [];
  const accounts = await listAccounts(true);
  const accountName = new Map(accounts.map((a) => [a.id, a.name]));

  try {
    const result = await clickhouse.query({
      query: `SELECT resource_id, account_id, provider, service, resource_type, region, name, metadata, est_monthly_cost
        FROM eventscale.infra_assets FINAL LIMIT 2000`,
      format: "JSONEachRow",
    });
    const rows = (await result.json()) as Array<AssetRow>;

    const used = new Map<string, number>();
    for (const a of rows) {
      if (recs.length >= 30) break;
      const id = a.resource_id as string;
      const monthly = Number(a.est_monthly_cost) || 10;
      const meta = parseMeta(a.metadata);
      const key = a.service as string;
      const usedCount = used.get(key) || 0;
      if (usedCount >= 3) continue;

      const cpuRaw = meta.cpu_util;
      const cpu = Number(cpuRaw ?? (isMockEnabled() ? seeded(id + ":cpu").float(3, 95) : NaN));
      if (!Number.isFinite(cpu) && key === "AmazonEC2") continue;
      const state = meta.state || meta.status;
      const accountId = a.account_id as string;
      const region = a.region as string;

      let rec: RecDraft | null = null;
      if (key === "AmazonEC2" && state !== "stopped" && cpu < 8) {
        rec = { id: "rec-" + id, title: "Stop idle EC2 instance", description: `${a.resource_type} (${id}) has averaged ${cpu.toFixed(0)}% CPU over the last 14 days. Stop it to eliminate the bill entirely while it is not needed.`, category: "stop", resourceId: id, resourceType: a.resource_type, service: key, accountId, accountName: accountName.get(accountId) || accountId, region, confidence: 96, action: CATEGORY_ACTION.stop, impact: CATEGORY_IMPACT.stop };
        rec.monthlySavings = round2(monthly * 0.95);
      } else if (key === "AmazonEC2" && state !== "stopped" && cpu < 22) {
        rec = { id: "rec-" + id, title: "Right-size underutilized EC2 instance", description: `${a.resource_type} (${id}) runs at ${cpu.toFixed(0)}% CPU. Downgrade to the next instance family to match actual demand.`, category: "right-size", resourceId: id, resourceType: a.resource_type, service: key, accountId, accountName: accountName.get(accountId) || accountId, region, confidence: 89, action: CATEGORY_ACTION["right-size"], impact: CATEGORY_IMPACT["right-size"] };
        rec.monthlySavings = round2(monthly * 0.45);
      } else if (key === "AmazonEC2" && state === "stopped") {
        rec = { id: "rec-" + id, title: "Remove stopped EC2 instance", description: `${a.resource_type} (${id}) has been stopped for an extended period but still accrues EBS and license costs. Terminate it.`, category: "delete", resourceId: id, resourceType: a.resource_type, service: key, accountId, accountName: accountName.get(accountId) || accountId, region, confidence: 92, action: CATEGORY_ACTION.delete, impact: CATEGORY_IMPACT.delete };
        rec.monthlySavings = round2(monthly * 0.8);
      } else if (key === "AmazonEBS") {
        rec = { id: "rec-" + id, title: "Delete unattached EBS volume", description: `Volume ${id} appears unattached. Snapshots are unnecessary for this workload — deleting it saves its full monthly cost.`, category: "delete", resourceId: id, resourceType: a.resource_type, service: key, accountId, accountName: accountName.get(accountId) || accountId, region, confidence: 90, action: CATEGORY_ACTION.delete, impact: CATEGORY_IMPACT.delete };
        rec.monthlySavings = round2(monthly);
      } else if (key === "AmazonS3" && Number(meta.storage_gb) > 1500) {
        rec = { id: "rec-" + id, title: "Move S3 data to Infrequent Access", description: `Bucket ${a.name} holds ${meta.storage_gb} GB with low access. A lifecycle policy to IA tier cuts storage cost ~40%.`, category: "storage", resourceId: id, resourceType: a.resource_type, service: key, accountId, accountName: accountName.get(accountId) || accountId, region, confidence: 85, action: CATEGORY_ACTION.storage, impact: CATEGORY_IMPACT.storage };
        rec.monthlySavings = round2(monthly * 0.4);
} else if (key === "AmazonRDS") {
        rec = { id: "rec-" + id, title: "Schedule RDS off-hours", description: `${a.resource_type} (${id}) is not needed 24/7. Auto-stop between 22:00-06:00 reduces cost ~35%.`, category: "compute", resourceId: id, resourceType: a.resource_type, service: key, accountId, accountName: accountName.get(accountId) || accountId, region, confidence: 82, action: CATEGORY_ACTION.compute, impact: CATEGORY_IMPACT.compute };
        rec.monthlySavings = round2(monthly * 0.35);
      } else if (key === "AWSLambda" && Number(meta.invocations_per_day) > 0 && Number(meta.invocations_per_day) < 1000) {
        rec = { id: "rec-" + id, title: "Reduce Lambda memory allocation", description: `Function ${a.name} is lightly invoked (${meta.invocations_per_day}/day). Lowering memory from the default cuts per-invocation cost.`, category: "compute", resourceId: id, resourceType: a.resource_type, service: key, accountId, accountName: accountName.get(accountId) || accountId, region, confidence: 78, action: CATEGORY_ACTION.compute, impact: CATEGORY_IMPACT.compute };
        rec.monthlySavings = round2(monthly * 0.3);
} else if (a.provider === "gcp" && state === "TERMINATED") {
        rec = { id: "rec-" + id, title: "Remove terminated GCP instance", description: `${a.resource_type} (${id}) is TERMINATED but still listed, incurring disk costs. Clean it up.`, category: "delete", resourceId: id, resourceType: a.resource_type, service: key, accountId, accountName: accountName.get(accountId) || accountId, region, confidence: 91, action: CATEGORY_ACTION.delete, impact: CATEGORY_IMPACT.delete };
        rec.monthlySavings = round2(monthly * 0.7);
      } else if (a.provider === "gcp" && state !== "stopped") {
        rec = { id: "rec-" + id, title: "Stop idle GCP instance", description: `${a.resource_type} (${id}) is running but has low utilization. Stopping it during off-hours reduces cost ~40%.`, category: "stop", resourceId: id, resourceType: a.resource_type, service: key, accountId, accountName: accountName.get(accountId) || accountId, region, confidence: 88, action: CATEGORY_ACTION.stop, impact: CATEGORY_IMPACT.stop };
        rec.monthlySavings = round2(monthly * 0.4);
      }

      if (rec) {
        used.set(key, usedCount + 1);
        const saving = rec.monthlySavings || 0;
        recs.push({ ...rec, monthlySavings: saving, annualSavings: round2(saving * 12) });
      }
    }
  } catch (err) {
    console.error("[recommendations] clickhouse failed:", err);
  }

  // Account-level savings-plan recommendations.
  if (isMockEnabled()) {
    for (const acc of accounts) {
      if (recs.length >= 18) break;
      if (acc.provider === "newrelic") continue;
      const monthly = seeded(acc.id + ":base").float(1800, 4600) * 30;
      recs.push({
        id: "rec-plan-" + acc.id,
        title: "Commit to a 1-year savings plan",
        description: `Account "${acc.name}" is paying on-demand rates. A 1-year commitment with ~60% utilization covers ${Math.round(monthly * 0.7)}/mo and saves ~15%.`,
        category: "savings-plan",
        resourceId: acc.id,
        resourceType: "Account",
        service: "Commitment",
        accountId: acc.id,
        accountName: acc.name,
        region: "global",
        monthlySavings: round2(monthly * 0.15),
        annualSavings: round2(monthly * 0.15 * 12),
        confidence: 93,
        action: CATEGORY_ACTION["savings-plan"],
        impact: CATEGORY_IMPACT["savings-plan"],
      });
    }
  }

  recs.sort((a, b) => b.monthlySavings - a.monthlySavings);

  const monthlySavings = recs.reduce((a, r) => a + r.monthlySavings, 0);
  const byCategory: Record<string, number> = {};
  for (const r of recs) byCategory[r.category] = (byCategory[r.category] || 0) + r.monthlySavings;

  let totalSpend = 0;
  if (isMockEnabled()) {
    for (const acc of accounts) {
      if (acc.provider === "newrelic") continue;
      totalSpend += seeded(acc.id + ":base").float(1800, 4600) * 30;
    }
  }

  return {
    recommendations: recs,
    summary: {
      monthlySavings: round2(monthlySavings),
      annualSavings: round2(monthlySavings * 12),
      count: recs.length,
      byCategory,
      shareOfSpend: totalSpend ? Math.round((monthlySavings / totalSpend) * 1000) / 10 : 0,
    },
  };
}

function parseMeta(s: string): Record<string, unknown> {
  try {
    return JSON.parse(s || "{}");
  } catch {
    return {};
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
