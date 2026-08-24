import { NextRequest, NextResponse } from "next/server";
import { queryCostDrilldown, type DrillLevel } from "@/lib/cost-drilldown";
import { requireRole } from "@/lib/guard";

// GET /api/events/cost/drilldown?level=account&path=provider:aws,account:acc_x&days=30
//
// Returns the hierarchical cost drill-down for the current scope: nodes for the
// requested level, the linked daily series + forecast for the scope, and the
// detected anomalies attributed to it. The frontend walks the hierarchy purely
// by passing the breadcrumb `path` (comma separated level:key pairs).
export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "events.cost-insights.view");
  if (guard.denied) return guard.denied;

  try {
    const sp = request.nextUrl.searchParams;
    const levelRaw = sp.get("level") || "provider";
    const level = (["provider", "account", "region", "service", "asset"] as DrillLevel[]).includes(levelRaw as DrillLevel)
      ? (levelRaw as DrillLevel)
      : "provider";

    const path = (sp.get("path") || "")
      .split(",")
      .filter(Boolean)
      .map((part) => {
        const [lvl, ...rest] = part.split(":");
        return { level: lvl as DrillLevel, key: rest.join(":") };
      })
      .filter((p) => p.key);

    const days = Number(sp.get("days") || 30);

    const payload = await queryCostDrilldown({ level, path, days });
    return NextResponse.json(payload);
  } catch (err) {
    console.error("[events/cost/drilldown] failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
