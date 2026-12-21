import { NextRequest, NextResponse } from "next/server";
import { runAnomalyDetection, listDetectedAnomalies } from "@/lib/anomaly";
import { correlateEvents, correlationSummary } from "@/lib/correlation";
import { refreshEventCostInsights } from "@/lib/event-cost";
import { requireRole, auditLog } from "@/lib/guard";

// GET: read persisted anomalies (no re-scan).
// POST: run the detectors against the live ledgers, persist, then re-correlate.
export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "events.anomalies.view");
  if (guard.denied) return guard.denied;
  try {
    const anomalies = await listDetectedAnomalies();
    const rows = await correlateEvents();
    const summary = correlationSummary(rows);
    return NextResponse.json({ anomalies, summary, events: rows });
  } catch (err) {
    console.error("[events/anomalies] failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "events.anomalies.run");
  if (guard.denied) return guard.denied;
  try {
    const { anomalies, summary } = await runAnomalyDetection();
    const rows = await correlateEvents();
    const correlated = correlationSummary(rows);
    const persisted = await refreshEventCostInsights();
    await auditLog({
      actor: guard.role || "capacity_planner",
      role: guard.role || "capacity_planner",
      action: "events.anomalies.run",
      resource: "/api/events/anomalies",
      detail: `Anomaly scan produced ${anomalies.length} detection(s); correlated ${correlated.detected} detected / ${correlated.seeded} seeded events (${summary.costAnomalies} cost, ${summary.trafficSpikes} traffic); cost insights: ${persisted.ledgerRows} ledger rows, ${persisted.forecastWindows} forecast windows`,
    });
    return NextResponse.json({ anomalies, detection: summary, summary: correlated, events: rows, costInsights: persisted });
  } catch (err) {
    console.error("[events/anomalies] run failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
