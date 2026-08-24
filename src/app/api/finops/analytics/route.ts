import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { getCostVelocity, getSeasonality, getBurnoutForecasts, getRightSizingRecommendations } from "@/lib/finops-analytics";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "capacity-planner.view");
  if (guard.denied) return guard.denied;

  try {
    const [velocity, seasonality, burnout, rightSizing] = await Promise.all([
      getCostVelocity(),
      getSeasonality(),
      getBurnoutForecasts(),
      getRightSizingRecommendations(),
    ]);

    return NextResponse.json({
      ok: true,
      velocity,
      seasonality,
      burnout,
      rightSizing,
    });
  } catch (err) {
    console.error("[api/finops/analytics] failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
