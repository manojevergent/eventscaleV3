import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { predictAnomalyWindows } from "@/lib/anomaly-forecast";

// Predictive anomaly windows for the capacity planner: when is the next anomaly
// most likely to hit, with confidence + pre-scaling recommendation.
export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "capacity-planner.view");
  if (guard.denied) return guard.denied;
  try {
    const days = Math.min(30, Math.max(1, Number(request.nextUrl.searchParams.get("days") || 7) || 7));
    const forecast = await predictAnomalyWindows(days);
    return NextResponse.json(forecast);
  } catch (err) {
    console.error("[capacity-planner/forecast] failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
