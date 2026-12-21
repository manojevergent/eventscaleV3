import { NextRequest, NextResponse } from "next/server";
import { refreshEventCostInsights, eventCostOverview } from "@/lib/event-cost";
import { requireRole, auditLog } from "@/lib/guard";

// GET: refresh every derived event-cost table, then return the overview.
// POST: refresh only (returns row counts) so the detector flow can persist
// the ledger/forecast/budget/allocations without re-reading the payload.
export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "events.cost-insights.view");
  if (guard.denied) return guard.denied;
  try {
    const persisted = await refreshEventCostInsights();
    const overview = await eventCostOverview();
    return NextResponse.json({ ...overview, persisted });
  } catch (err) {
    console.error("[events/cost-insights] failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "events.cost-insights.refresh");
  if (guard.denied) return guard.denied;
  try {
    const persisted = await refreshEventCostInsights();
    await auditLog({
      actor: guard.role || "finance",
      role: guard.role || "finance",
      action: "events.cost-insights.refresh",
      resource: "/api/events/cost-insights",
      detail: `Refreshed event cost intelligence: ${persisted.ledgerRows} ledger rows, ${persisted.forecastWindows} forecast windows, ${persisted.budgetAlerts} budget alerts, ${persisted.sloRows} slo rows, ${persisted.allocations} allocations`,
    });
    return NextResponse.json({ ok: true, persisted });
  } catch (err) {
    console.error("[events/cost-insights] refresh failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
