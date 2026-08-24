// RBAC path rules — pure, no node/client imports so it can run in the Edge
// middleware. The API guard + audit writer live in lib/guard.ts (node only).

export type Role = "admin" | "finance" | "capacity_planner" | "viewer";

export const ROLE_LABEL: Record<Role, string> = {
  admin: "Admin",
  finance: "Finance",
  capacity_planner: "Capacity Planner",
  viewer: "Viewer",
};

export const ALL_ROLES: Role[] = ["admin", "finance", "capacity_planner", "viewer"];

// Route-level roles. Pages and APIs under each prefix require one of the roles.
// admin implicitly has access to everything.
const ROUTE_ROLES: Array<{ prefix: string; roles: Role[] }> = [
  { prefix: "/dashboard/billing", roles: ["finance"] },
  { prefix: "/dashboard/invoices", roles: ["finance"] },
  { prefix: "/dashboard/subscriptions", roles: ["finance"] },
  { prefix: "/dashboard/budgets", roles: ["finance"] },
  { prefix: "/dashboard/alerts", roles: ["finance", "capacity_planner"] },
  { prefix: "/dashboard/reports", roles: ["finance"] },
  { prefix: "/dashboard/management-report", roles: ["finance"] },
  { prefix: "/dashboard/recommendations", roles: ["finance"] },
  { prefix: "/dashboard/commitments", roles: ["finance"] },
  { prefix: "/dashboard/assets-mapping", roles: ["finance", "capacity_planner"] },
  { prefix: "/dashboard/customers", roles: ["finance", "capacity_planner"] },
  { prefix: "/dashboard/tags", roles: ["finance", "capacity_planner"] },
  { prefix: "/dashboard/unit-economics", roles: ["finance"] },
  { prefix: "/dashboard/cost", roles: ["finance"] },
  { prefix: "/dashboard/cost-insights", roles: ["finance"] },
  { prefix: "/dashboard/event-cost", roles: ["finance"] },
  { prefix: "/dashboard/capacity", roles: ["capacity_planner"] },
  { prefix: "/dashboard/correlation", roles: ["capacity_planner"] },
  { prefix: "/dashboard/planned-events", roles: ["capacity_planner"] },
  { prefix: "/dashboard/capacity-planner", roles: ["capacity_planner"] },
  { prefix: "/dashboard/infrastructure", roles: ["capacity_planner"] },
  { prefix: "/dashboard/settings", roles: ["admin"] },
  { prefix: "/dashboard/integrations", roles: ["admin"] },
  { prefix: "/dashboard/audit", roles: ["admin"] },
  { prefix: "/api/billing", roles: ["finance"] },
  { prefix: "/api/invoices", roles: ["finance"] },
  { prefix: "/api/vendor-invoices", roles: ["finance"] },
  { prefix: "/api/subscriptions", roles: ["finance"] },
  { prefix: "/api/budgets", roles: ["finance"] },
  { prefix: "/api/alert-rules", roles: ["finance", "capacity_planner"] },
  { prefix: "/api/alert-events", roles: ["finance", "capacity_planner"] },
  { prefix: "/api/capacity-planner", roles: ["capacity_planner"] },
  { prefix: "/api/events/anomalies", roles: ["capacity_planner"] },
  { prefix: "/api/events/correlation", roles: ["capacity_planner"] },
  { prefix: "/api/events/cost-insights", roles: ["finance"] },
  { prefix: "/api/events/cost", roles: ["finance"] },
  { prefix: "/api/cost-insights", roles: ["finance"] },
  { prefix: "/api/reports", roles: ["finance"] },
  { prefix: "/api/export", roles: ["finance"] },
  { prefix: "/api/cost/ingest", roles: ["finance"] },
  { prefix: "/api/settings", roles: ["admin"] },
  { prefix: "/api/providers", roles: ["admin"] },
  { prefix: "/api/scrape", roles: ["admin"] },
  { prefix: "/api/backup", roles: ["admin"] },
  { prefix: "/api/audit", roles: ["admin"] },
  // Shared pages/routes (accessible to every non-admin role) — must be listed
  // so the deny-by-default default in canAccess() doesn't lock out legit users.
  { prefix: "/dashboard/overview", roles: ["finance", "capacity_planner", "viewer"] },
  { prefix: "/dashboard/trends", roles: ["finance", "capacity_planner", "viewer"] },
  { prefix: "/dashboard/events", roles: ["finance", "capacity_planner", "viewer"] },
  { prefix: "/dashboard/assets-cost", roles: ["finance", "capacity_planner"] },
  // API routes that were previously unprotected (any of these first-match
  // entries are more specific than the shared prefixes below).
  { prefix: "/api/metrics", roles: ["finance", "capacity_planner", "viewer"] },
  { prefix: "/api/search-index", roles: ["finance", "capacity_planner", "viewer"] },
  { prefix: "/api/trends", roles: ["finance", "capacity_planner", "viewer"] },
  { prefix: "/api/events", roles: ["finance", "capacity_planner", "viewer"] },
  { prefix: "/api/cost", roles: ["finance", "capacity_planner"] },
  { prefix: "/api/calendar", roles: ["capacity_planner"] },
  { prefix: "/api/capacity", roles: ["capacity_planner"] },
  { prefix: "/api/infrastructure", roles: ["capacity_planner"] },
  { prefix: "/api/unit-economics", roles: ["finance"] },
  { prefix: "/api/recommendations", roles: ["finance"] },
  { prefix: "/api/remediations", roles: ["finance"] },
  { prefix: "/api/commitments", roles: ["finance"] },
  { prefix: "/api/customers", roles: ["finance", "capacity_planner"] },
  { prefix: "/api/focus", roles: ["finance"] },
  { prefix: "/api/fx", roles: ["finance"] },
  { prefix: "/api/tokens", roles: ["admin"] },
  { prefix: "/api/invites", roles: ["admin"] },
  { prefix: "/api/mfa", roles: ["admin", "finance", "capacity_planner", "viewer"] },
  { prefix: "/api/v1", roles: ["admin", "finance", "capacity_planner", "viewer"] },
  { prefix: "/api/integrations", roles: ["admin"] },
  { prefix: "/api/users", roles: ["admin"] },
  { prefix: "/api/llm", roles: ["admin", "finance", "capacity_planner"] },
  { prefix: "/api/newrelic/nrql", roles: ["finance", "capacity_planner"] },
  { prefix: "/api/newrelic/sync-traffic", roles: ["admin", "finance", "capacity_planner"] },
  { prefix: "/api/newrelic/connection", roles: ["admin"] },
  { prefix: "/api/newrelic/traffic-config", roles: ["admin", "finance", "capacity_planner"] },
  { prefix: "/dashboard/ai", roles: ["finance", "capacity_planner"] },
];

export function roleForPath(pathname: string): Role[] | null {
  for (const r of ROUTE_ROLES) {
    if (pathname === r.prefix || pathname.startsWith(r.prefix + "/")) return r.roles;
  }
  return null;
}

export function canAccess(role: string | undefined | null, pathname: string): boolean {
  if (role === "admin") return true;
  const roles = roleForPath(pathname);
  if (!roles) return false;
  return !!role && roles.includes(role as Role);
}

export function getAllowedRedirect(role: string | undefined | null, pathname: string): string | null {
  if (canAccess(role, pathname)) return null;
  if (role === "finance") return "/dashboard/billing";
  return "/dashboard/overview";
}
