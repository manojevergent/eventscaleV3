import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { eventCostBreakdown } from "@/lib/events";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "events.view");
  if (guard.denied) return guard.denied;
  const region = request.nextUrl.searchParams.get("region") || undefined;
  const customer = request.nextUrl.searchParams.get("customer") || undefined;
  const asset = request.nextUrl.searchParams.get("asset") || undefined;

  const breakdown = await eventCostBreakdown();

  if (region || customer || asset) {
    const filtered = breakdown.events.filter(
      (e) => (!region || e.region === region) && (!customer || e.customer === customer) && (!asset || e.asset === asset)
    );
    const total = filtered.reduce((a, e) => a + e.costImpact, 0);
    return NextResponse.json({ total: Math.round(total * 100) / 100, events: filtered.length, filtered });
  }

  return NextResponse.json(breakdown);
}
