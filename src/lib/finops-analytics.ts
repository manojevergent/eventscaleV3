import { clickhouse } from "@/lib/clickhouse";

function esc(s: string): string {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\u0000/g, "");
}

export interface VelocityMetric {
  service: string;
  currentSpend7d: number;
  previousSpend7d: number;
  velocityPct: number; // % change week-over-week
  momentumScore: number; // acceleration score (-100 to +100)
  status: "accelerating" | "stable" | "decelerating";
}

export interface SeasonalityPoint {
  dayOfWeek: string;
  avgCost: number;
  variancePct: number;
}

export interface BurnoutForecast {
  budgetName: string;
  budgetAmount: number;
  currentSpendMtd: number;
  dailyBurnRate: number;
  daysRemainingToExhaustion: number | null; // null if under budget or steady
  projectedMonthEndSpend: number;
  status: "safe" | "warning" | "breach-imminent";
}

export interface RightSizingRecommendation {
  resourceId: string;
  name: string;
  service: string;
  region: string;
  currentInstanceType: string;
  recommendedInstanceType: string;
  avgUtilizationPct: number;
  monthlySavingsUsd: number;
  reason: string;
}

// 1. Cost Velocity & Momentum Scoring
export async function getCostVelocity(): Promise<VelocityMetric[]> {
  try {
    const res = await clickhouse.query({
      query: `
        SELECT 
          service,
          sum(if(timestamp >= now() - INTERVAL 7 DAY, cost_usd, 0)) AS cur_7d,
          sum(if(timestamp >= now() - INTERVAL 14 DAY AND timestamp < now() - INTERVAL 7 DAY, cost_usd, 0)) AS prev_7d,
          sum(if(timestamp >= now() - INTERVAL 21 DAY AND timestamp < now() - INTERVAL 14 DAY, cost_usd, 0)) AS old_7d
        FROM eventscale.resource_cost
        WHERE timestamp >= now() - INTERVAL 21 DAY
        GROUP BY service
        ORDER BY cur_7d DESC
        LIMIT 15
      `,
      format: "JSONEachRow",
    });
    const rows = (await res.json()) as Array<{ service: string; cur_7d: string; prev_7d: string; old_7d: string }>;
    return rows.map((r) => {
      const cur = Number(r.cur_7d) || 0;
      const prev = Number(r.prev_7d) || 0.01;
      const old = Number(r.old_7d) || 0.01;
      const velocityPct = Math.round(((cur - prev) / prev) * 1000) / 10;
      const prevVelocity = (prev - old) / old;
      const currentVelocity = (cur - prev) / prev;
      const momentumScore = Math.round((currentVelocity - prevVelocity) * 100);
      const status = velocityPct > 15 ? "accelerating" : velocityPct < -5 ? "decelerating" : "stable";
      return {
        service: r.service || "Shared Infra",
        currentSpend7d: Math.round(cur * 100) / 100,
        previousSpend7d: Math.round(prev * 100) / 100,
        velocityPct,
        momentumScore,
        status,
      };
    });
  } catch (err) {
    console.error("[finops-analytics] velocity failed:", err);
    return [];
  }
}

// 2. Seasonality & Decomposition
export async function getSeasonality(): Promise<SeasonalityPoint[]> {
  try {
    const res = await clickhouse.query({
      query: `
        SELECT 
          toDayOfWeek(timestamp) AS dow,
          avg(cost_usd) * 24 AS avg_daily_cost
        FROM eventscale.resource_cost
        WHERE timestamp >= now() - INTERVAL 30 DAY
        GROUP BY dow
        ORDER BY dow
      `,
      format: "JSONEachRow",
    });
    const rows = (await res.json()) as Array<{ dow: string; avg_daily_cost: string }>;
    const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const parsed = rows.map((r) => ({
      dow: Number(r.dow) % 7,
      cost: Number(r.avg_daily_cost) || 0,
    }));
    const totalAvg = parsed.reduce((acc, x) => acc + x.cost, 0) / (parsed.length || 1);

    return parsed.map((p) => ({
      dayOfWeek: days[p.dow] || "Day",
      avgCost: Math.round(p.cost * 100) / 100,
      variancePct: totalAvg > 0 ? Math.round(((p.cost - totalAvg) / totalAvg) * 1000) / 10 : 0,
    }));
  } catch (err) {
    console.error("[finops-analytics] seasonality failed:", err);
    return [];
  }
}

// 8. Days-to-Exhaustion Forecasting (Burnout rate)
export async function getBurnoutForecasts(): Promise<BurnoutForecast[]> {
  try {
    const res = await clickhouse.query({
      query: `
        SELECT b.name, b.amount,
          (SELECT sum(cost_usd) FROM eventscale.resource_cost WHERE toYYYYMM(timestamp) = toYYYYMM(now())) AS mtd_spend
        FROM eventscale.budgets FINAL
        LIMIT 10
      `,
      format: "JSONEachRow",
    });
    const rows = (await res.json()) as Array<{ name: string; amount: string; mtd_spend: string }>;
    const dayOfMonth = new Date().getDate();
    const daysInMonth = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0).getDate();

    return rows.map((r) => {
      const budgetAmount = Number(r.amount) || 10000;
      const mtdSpend = Number(r.mtd_spend) || 0;
      const dailyBurnRate = dayOfMonth > 0 ? mtdSpend / dayOfMonth : mtdSpend / 1;
      const remainingBudget = budgetAmount - mtdSpend;
      const daysRemainingToExhaustion = dailyBurnRate > 0 && remainingBudget > 0 ? Math.round(remainingBudget / dailyBurnRate) : remainingBudget <= 0 ? 0 : null;
      const projectedMonthEndSpend = Math.round(dailyBurnRate * daysInMonth);
      const status: BurnoutForecast["status"] = projectedMonthEndSpend > budgetAmount * 1.1 ? "breach-imminent" : projectedMonthEndSpend > budgetAmount ? "warning" : "safe";

      return {
        budgetName: r.name,
        budgetAmount: Math.round(budgetAmount * 100) / 100,
        currentSpendMtd: Math.round(mtdSpend * 100) / 100,
        dailyBurnRate: Math.round(dailyBurnRate * 100) / 100,
        daysRemainingToExhaustion,
        projectedMonthEndSpend,
        status,
      };
    });
  } catch (err) {
    console.error("[finops-analytics] burnout failed:", err);
    return [];
  }
}

// 3. Right-Sizing Advisor
export async function getRightSizingRecommendations(): Promise<RightSizingRecommendation[]> {
  try {
    const res = await clickhouse.query({
      query: `
        SELECT id, account_id, provider, service, resource_id, region, name, resource_type, est_monthly_cost, metadata
        FROM eventscale.infra_assets FINAL
        ORDER BY est_monthly_cost DESC
        LIMIT 25
      `,
      format: "JSONEachRow",
    });
    const rows = (await res.json()) as Array<{ id: string; service: string; resource_id: string; region: string; name: string; resource_type: string; est_monthly_cost: string; metadata?: string }>;
    
    const { isMockEnabled } = await import("@/lib/mock-mode");
    return rows
      .filter((r) => Number(r.est_monthly_cost) > 500)
      .map((r, i) => {
        const cost = Number(r.est_monthly_cost) || 1000;
        let util: number | null = null;
        try {
          const meta = r.metadata ? JSON.parse(r.metadata) as { cpu_util?: number; cpu_util_pct?: number } : {};
          util = typeof meta.cpu_util === "number" ? meta.cpu_util : typeof meta.cpu_util_pct === "number" ? meta.cpu_util_pct : null;
        } catch {
          util = null;
        }
        const avgUtilizationPct = util ?? (isMockEnabled() ? 15 + ((i * 13) % 45) : null);
        if (avgUtilizationPct == null || avgUtilizationPct >= 35) return null;

        const savings = Math.round(cost * 0.35);
        const type = r.resource_type || "m5.4xlarge";
        const downType = type.includes("4xlarge") ? "m5.2xlarge" : type.includes("2xlarge") ? "m5.xlarge" : "t3.large";

        return {
          resourceId: r.resource_id,
          name: r.name,
          service: r.service,
          region: r.region,
          currentInstanceType: type,
          recommendedInstanceType: downType,
          avgUtilizationPct,
          monthlySavingsUsd: savings,
          reason: `Average CPU utilization over 30 days is ${avgUtilizationPct}%, well below the 40% right-sizing threshold.`,
        };
      })
      .filter(Boolean) as RightSizingRecommendation[];
  } catch (err) {
    console.error("[finops-analytics] right-sizing failed:", err);
    return [];
  }
}
