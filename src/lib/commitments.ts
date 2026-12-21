import { chInsertRows, chSelect } from "@/lib/clickhouse";
import { ensureSchema } from "@/lib/schema";
import { listAccounts } from "@/lib/accounts";
import { isAwsConfigured } from "@/lib/providers/aws";

export async function syncCommitments(): Promise<number> {
  await ensureSchema();
  const accounts = await listAccounts(true);
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  let n = 0;
  for (const acc of accounts) {
    if (acc.provider !== "aws" || !isAwsConfigured(acc.config)) continue;
    try {
      const { CostExplorerClient, GetCostAndUsageCommand } = await import("@aws-sdk/client-cost-explorer");
      const client = new CostExplorerClient({
        region: "us-east-1",
        credentials: {
          accessKeyId: String(acc.config.accessKeyId),
          secretAccessKey: String(acc.config.secretAccessKey),
          sessionToken: acc.config.sessionToken ? String(acc.config.sessionToken) : undefined,
        },
      });
      const end = new Date();
      const start = new Date(end.getTime() - 7 * 86400000);
      const fmt = (d: Date) => d.toISOString().slice(0, 10);
      const resp = await client.send(
        new GetCostAndUsageCommand({
          TimePeriod: { Start: fmt(start), End: fmt(end) },
          Granularity: "DAILY",
          Metrics: ["UnblendedCost"],
          GroupBy: [{ Type: "DIMENSION", Key: "PURCHASE_TYPE" }],
        })
      );
      const totals: Record<string, number> = {};
      for (const t of resp.ResultsByTime || []) {
        for (const g of t.Groups || []) {
          const key = g.Keys?.[0] || "Unknown";
          totals[key] = (totals[key] || 0) + Number(g.Metrics?.UnblendedCost?.Amount || 0);
        }
      }
      const onDemand = totals["On Demand"] || totals["OnDemand"] || 0;
      const sp = Object.entries(totals).filter(([k]) => /savings/i.test(k)).reduce((a, [, v]) => a + v, 0);
      const ri = Object.entries(totals).filter(([k]) => /reserv/i.test(k)).reduce((a, [, v]) => a + v, 0);
      const covered = sp + ri;
      const denom = covered + onDemand;
      const coverage = denom ? (covered / denom) * 100 : 0;
      await chInsertRows("eventscale.commitments", [
        {
          id: acc.id + ":purchase",
          provider: "aws",
          account_id: acc.id,
          kind: "purchase-mix",
          coverage_pct: coverage,
          utilized_pct: coverage,
          hourly_commitment: 0,
          on_demand_cost: onDemand,
          expires_at: null,
          region: "",
          updated_at: now,
        },
      ]);
      n++;
    } catch (err) {
      console.warn("[commitments] coverage failed for", acc.id, err);
    }
  }
  return n;
}

export async function listCommitments() {
  await ensureSchema();
  try {
    return await chSelect<Record<string, string | number>>(
      `SELECT id, provider, account_id, kind, coverage_pct, utilized_pct, hourly_commitment, on_demand_cost, expires_at, region, updated_at
       FROM eventscale.commitments FINAL ORDER BY updated_at DESC`
    );
  } catch {
    return [];
  }
}
