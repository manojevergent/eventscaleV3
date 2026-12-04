import { NextRequest, NextResponse } from "next/server";
import { buildCostDashboard, type CostParams } from "@/lib/cost-engine";
import { cachedJson } from "@/lib/http-cache";
import { requireRole } from "@/lib/guard";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "read.cost");
  if (guard.denied) return guard.denied;
  try {
    const sp = request.nextUrl.searchParams;
    const dashboard = await buildCostDashboard({
      accountId: sp.get("accountId") || undefined,
      days: sp.get("days") ? Number(sp.get("days")) : undefined,
      from: sp.get("from") || undefined,
      to: sp.get("to") || undefined,
      granularity: (sp.get("granularity") as CostParams["granularity"]) || "daily",
      metric: (sp.get("metric") as CostParams["metric"]) || "amortized",
      groupBy: (sp.get("groupBy") as CostParams["groupBy"]) || "service",
      forecast: sp.get("forecast") !== "0",
    });
    return cachedJson(dashboard, 30);
  } catch (err) {
    console.error("[cost] failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
