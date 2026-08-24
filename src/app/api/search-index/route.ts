import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { clickhouse } from "@/lib/clickhouse";
import { requireRole } from "@/lib/guard";
import { canAccess, type Role } from "@/lib/rbac";

const NAV_PAGES = [
  { name: "Overview", href: "/dashboard/overview" },
  { name: "Cost & Spend", href: "/dashboard/cost" },
  { name: "Cost Intelligence", href: "/dashboard/cost-insights" },
  { name: "Management Report", href: "/dashboard/management-report" },
  { name: "Trends", href: "/dashboard/trends" },
  { name: "Unit Economics", href: "/dashboard/unit-economics" },
  { name: "Budgets", href: "/dashboard/budgets" },
  { name: "Event Cost", href: "/dashboard/event-cost" },
  { name: "Recommendations", href: "/dashboard/recommendations" },
  { name: "Billing Overview", href: "/dashboard/billing" },
  { name: "Invoices", href: "/dashboard/invoices" },
  { name: "Subscriptions", href: "/dashboard/subscriptions" },
  { name: "Assets", href: "/dashboard/infrastructure" },
  { name: "Events", href: "/dashboard/events" },
  { name: "Planned Events", href: "/dashboard/planned-events" },
  { name: "Capacity", href: "/dashboard/capacity" },
  { name: "Event Planner", href: "/dashboard/capacity-planner" },
  { name: "Correlation", href: "/dashboard/correlation" },
  { name: "Reports", href: "/dashboard/reports" },
  { name: "Alerts", href: "/dashboard/alerts" },
  { name: "AI Integrations", href: "/dashboard/ai" },
  { name: "Integrations", href: "/dashboard/integrations" },
  { name: "Audit", href: "/dashboard/audit" },
  { name: "Settings", href: "/dashboard/settings" },
];

async function q<T>(query: string): Promise<T[]> {
  try {
    const res = await clickhouse.query({ query, format: "JSONEachRow" });
    return (await res.json()) as T[];
  } catch (err) {
    console.error("[search-index] query failed:", err);
    return [];
  }
}

export async function GET(req: NextRequest) {
  const guarded = await requireRole(req, "search");
  if (guarded.denied) return guarded.denied;
  const session = await auth();
  const sessionUser = session?.user as { role?: string } | undefined;
  const role = (sessionUser?.role as Role) || "";

  const pages = NAV_PAGES.filter((p) => canAccess(role, p.href));

  const [assets, events, rules, budgets, invoices] = await Promise.all([
    q<Record<string, unknown>>(
      `SELECT name, provider, service, region, est_monthly_cost FROM eventscale.infra_assets FINAL ORDER BY est_monthly_cost DESC LIMIT 40`
    ),
    q<Record<string, unknown>>(
      `SELECT event_id, source, event_type, customer_name, started_at, predicted_cost FROM eventscale.detected_events FINAL ORDER BY started_at DESC LIMIT 30`
    ),
    q<Record<string, unknown>>(
      `SELECT id, name, metric, severity, enabled FROM eventscale.alert_rules FINAL ORDER BY created_at DESC LIMIT 20`
    ),
    q<Record<string, unknown>>(`SELECT id, name, scope, team, amount FROM eventscale.budgets FINAL ORDER BY created_at DESC LIMIT 12`),
    q<Record<string, unknown>>(
      `SELECT id, customer_name, period, status, total FROM eventscale.invoices FINAL ORDER BY id DESC LIMIT 20`
    ),
  ]);

  return NextResponse.json({
    pages,
    assets,
    events,
    rules,
    budgets,
    invoices,
  });
}
