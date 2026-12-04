import { chInsertRows, chSelect } from "@/lib/clickhouse";
import { ensureSchema } from "@/lib/schema";
import { listAccounts } from "@/lib/accounts";
import {
  isAwsConfigured,
  fetchSavingsPlansCoverage,
  fetchSavingsPlansUtilization,
  fetchReservationCoverage,
  fetchReservationUtilization,
  fetchSavingsPlansRecommendation,
  fetchReservationRecommendation,
} from "@/lib/providers/aws";

// The two highest-spend RI-eligible services in this account (confirmed via
// the real cost ledger) — expand this list if other services grow enough to
// carry a commitment recommendation.
const RI_SERVICES = ["Amazon Elastic Compute Cloud - Compute", "Amazon Relational Database Service"];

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

      // Real per-commitment-type coverage & utilization, via Cost Explorer's
      // dedicated APIs rather than the PURCHASE_TYPE proxy above (which mixes
      // coverage and utilization into one rough number).
      const [spCoverage, spUtilization, riCoverage, riUtilization] = await Promise.all([
        fetchSavingsPlansCoverage(acc.config, 30),
        fetchSavingsPlansUtilization(acc.config, 30),
        fetchReservationCoverage(acc.config, 30),
        fetchReservationUtilization(acc.config, 30),
      ]);
      const rows: Array<Record<string, unknown>> = [];
      if (spCoverage || spUtilization) {
        rows.push({
          id: acc.id + ":sp",
          provider: "aws",
          account_id: acc.id,
          kind: "savings-plan",
          coverage_pct: spCoverage?.coveragePct || 0,
          utilized_pct: spUtilization?.utilizationPct || 0,
          hourly_commitment: spUtilization?.totalCommitment || 0,
          on_demand_cost: spCoverage?.onDemandCost || 0,
          expires_at: null,
          region: "",
          updated_at: now,
        });
      }
      if (riCoverage || riUtilization) {
        rows.push({
          id: acc.id + ":ri",
          provider: "aws",
          account_id: acc.id,
          kind: "reservation",
          coverage_pct: riCoverage?.coveragePct || 0,
          utilized_pct: riUtilization?.utilizationPct || 0,
          hourly_commitment: riUtilization?.totalCommitment || 0,
          on_demand_cost: riCoverage?.onDemandCost || 0,
          expires_at: null,
          region: "",
          updated_at: now,
        });
      }
      if (rows.length) {
        await chInsertRows("eventscale.commitments", rows);
      }
    } catch (err) {
      console.warn("[commitments] coverage failed for", acc.id, err);
    }
  }
  return n;
}

export async function syncCommitmentRecommendations(): Promise<number> {
  await ensureSchema();
  const accounts = await listAccounts(true);
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  let n = 0;
  for (const acc of accounts) {
    if (acc.provider !== "aws" || !isAwsConfigured(acc.config)) continue;
    try {
      const results = await Promise.all([
        fetchSavingsPlansRecommendation(acc.config),
        ...RI_SERVICES.map((svc) => fetchReservationRecommendation(acc.config, svc)),
      ]);
      const rows = results
        .filter((r): r is NonNullable<typeof r> => r != null)
        .map((r) => ({
          id: acc.id + ":" + r.commitmentType + ":" + r.service,
          account_id: acc.id,
          commitment_type: r.commitmentType,
          service: r.service,
          payment_option: r.paymentOption,
          term: r.term,
          recommended_hourly_commitment: r.recommendedHourlyCommitment,
          estimated_monthly_savings: r.estimatedMonthlySavings,
          estimated_savings_pct: r.estimatedSavingsPct,
          upfront_cost: r.upfrontCost,
          current_on_demand_spend: r.currentOnDemandSpend,
          generated_at: now,
        }));
      if (rows.length) {
        await chInsertRows("eventscale.commitment_recommendations", rows);
        n += rows.length;
      }
    } catch (err) {
      console.warn("[commitments] recommendation sync failed for", acc.id, ":", err instanceof Error ? err.message : err);
    }
  }
  return n;
}

export async function listCommitmentRecommendations() {
  await ensureSchema();
  try {
    // Only return recommendations from the most recent sync cycle (within 48h).
    // ReplacingMergeTree replaces rows with the same id but never deletes rows
    // whose id stops being generated — without this filter, withdrawn
    // recommendations (e.g. after buying an RI) persist indefinitely.
    return await chSelect<Record<string, string | number>>(
      `SELECT id, account_id, commitment_type, service, payment_option, term,
              recommended_hourly_commitment, estimated_monthly_savings,
              estimated_savings_pct, upfront_cost, current_on_demand_spend, generated_at
       FROM eventscale.commitment_recommendations FINAL
       WHERE generated_at >= now() - INTERVAL 48 HOUR
       ORDER BY estimated_monthly_savings DESC`
    );
  } catch {
    return [];
  }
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
