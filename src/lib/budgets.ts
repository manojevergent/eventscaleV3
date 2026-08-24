import { clickhouse } from "@/lib/clickhouse";
import { seeded } from "@/lib/mock";
import { isMockEnabled } from "@/lib/mock-mode";
import { listAccounts } from "@/lib/accounts";
import { vendorMtdSpend } from "@/lib/vendor-invoices";

const TEAM_WEIGHTS: Record<string, number> = {
  Engineering: 0.42,
  Data: 0.2,
  Growth: 0.16,
  Core: 0.12,
  Security: 0.1,
};

export interface Budget {
  id: string;
  name: string;
  scope: string;
  team: string;
  amount: number;
  createdAt: string;
  updatedAt: string;
  mtdSpend: number;
  forecast: number;
  spendPct: number;
  forecastPct: number;
  burnRate: number;
  dailyRate: number;
  status: "on-track" | "at-risk" | "over";
  projectedOverspend: number;
  daysElapsed: number;
  daysInMonth: number;
  series: Array<{ date: string; spend: number; budget: number }>;
}

interface SpendBase {
  daily: number;
  monthDays: number;
}

interface BudgetRow {
  id: string;
  name: string;
  scope: string;
  team: string;
  amount: string | number;
  created_at: string;
  updated_at: string;
}

export async function spendBase(): Promise<SpendBase> {
  try {
    const res = await clickhouse.query({
      query: `SELECT sum(cost_usd) AS c FROM eventscale.resource_cost WHERE timestamp >= now() - INTERVAL 1 DAY`,
      format: "JSONEachRow",
    });
    const rows = (await res.json()) as Array<{ c: string }>;
    const daily = Number(rows[0]?.c || 0);
    if (daily > 0) return { daily, monthDays: 30 };
  } catch {
    /* fall through */
  }
  if (!isMockEnabled()) return { daily: 0, monthDays: 30 };
  try {
    const accounts = await listAccounts(true);
    let daily = 0;
    for (const acc of accounts) {
      if (acc.provider === "newrelic") continue;
      daily += seeded(acc.id + ":base").float(1800, 4600) * 0.955;
    }
    if (daily > 0) return { daily, monthDays: 30 };
  } catch (err) {
    console.error("[budgets] account model failed, using seeded:", err);
  }
  const daily = seeded("budget:spend").float(5200, 7200);
  return { daily, monthDays: 30 };
}

async function listBudgetRows(): Promise<Array<{ id: string; name: string; scope: string; team: string; amount: number; createdAt: string; updatedAt: string }>> {
  try {
    const result = await clickhouse.query({
      query: "SELECT id, name, scope, team, amount, created_at, updated_at FROM eventscale.budgets FINAL ORDER BY amount DESC",
      format: "JSONEachRow",
    });
    return ((await result.json()) as Array<BudgetRow>).map((r) => ({
      id: r.id,
      name: r.name,
      scope: r.scope,
      team: r.team,
      amount: Number(r.amount) || 0,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  } catch (err) {
    console.error("[budgets] list failed:", err);
    return [];
  }
}

function teamShare(team: string): number {
  return TEAM_WEIGHTS[team] ?? 1;
}

export async function listBudgets(): Promise<Budget[]> {
  const base = await spendBase();
  const now = new Date();
  const daysElapsed = now.getUTCDate();
  const daysInMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  const vendorSpend = await vendorMtdSpend();

  const rows = await listBudgetRows();
  const scaled = new Map<string, number>();
  let totalWeight = 0;
  for (const r of rows) {
    if (r.scope === "all") continue;
    totalWeight += teamShare(r.team);
  }

  return rows.map((r) => {
    const share = r.scope === "all" ? 1 : totalWeight > 0 ? teamShare(r.team) / totalWeight : 0;
    const varSeed = isMockEnabled() ? seeded("budget:" + r.id + ":var").float(0.92, 1.08) : 1;
    const dailyRate = base.daily * share * varSeed;
    const mtdSpend = Math.round((dailyRate * daysElapsed + (r.scope === "all" ? vendorSpend : 0)) * 100) / 100;
    const forecast = Math.round((dailyRate * daysInMonth + (r.scope === "all" ? vendorSpend : 0)) * 100) / 100;
    const spendPct = r.amount ? Math.round((mtdSpend / r.amount) * 1000) / 10 : 0;
    const forecastPct = r.amount ? Math.round((forecast / r.amount) * 1000) / 10 : 0;
    const burnRate = forecast / Math.max(1, r.amount);
    const status: Budget["status"] = mtdSpend >= r.amount ? "over" : forecastPct >= 100 || spendPct >= 85 ? "at-risk" : "on-track";
    const projectedOverspend = Math.round(Math.max(0, forecast - r.amount) * 100) / 100;

    const series = Array.from({ length: 30 }, (_, i) => {
      const date = new Date(Date.now() - (29 - i) * 86400000);
      const dayFactor = (() => {
        if (!isMockEnabled()) return 1;
        const rnd = seeded("budget:" + r.id + ":d" + i);
        return i >= 30 - base.monthDays ? rnd.float(0.75, 1.3) : rnd.float(0.5, 0.7);
      })();
      const vendorPortion = r.scope === "all" ? vendorSpend / Math.max(1, daysInMonth) : 0;
      return {
        date: date.toISOString().slice(0, 10),
        spend: Math.round((dailyRate * dayFactor + vendorPortion) * 100) / 100,
        budget: Math.round((r.amount / daysInMonth) * 100) / 100,
      };
    });
    if (!scaled.has(r.team)) scaled.set(r.team, dailyRate);

    return {
      id: r.id,
      name: r.name,
      scope: r.scope,
      team: r.team,
      amount: r.amount,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      mtdSpend,
      forecast,
      spendPct,
      forecastPct,
      burnRate: Math.round(burnRate * 100) / 100,
      dailyRate: Math.round(dailyRate * 100) / 100,
      status,
      projectedOverspend,
      daysElapsed,
      daysInMonth,
      series,
    };
  });
}

export async function upsertBudget(input: {
  id?: string;
  name: string;
  scope: string;
  team: string;
  amount: number;
}): Promise<Budget> {
  const id = input.id || "b-" + Math.random().toString(36).slice(2, 10);
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  await clickhouse.command({
    query: `INSERT INTO eventscale.budgets (id, name, scope, team, amount, created_at, updated_at) VALUES
      ('${esc(id)}', '${esc(input.name)}', '${esc(input.scope)}', '${esc(input.team)}', ${Number(input.amount) || 0}, '${now}', '${now}')`,
  });
  const budgets = await listBudgets();
  return budgets.find((b) => b.id === id) || budgets[0];
}

export async function deleteBudget(id: string): Promise<void> {
  await clickhouse.command({
    query: `ALTER TABLE eventscale.budgets DELETE WHERE id = '${esc(id)}'`,
  });
}

function esc(s: string): string {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\u0000/g, "");
}
