import { NextRequest, NextResponse } from "next/server";
import { capacityFleet } from "@/lib/capacity";
import { requireRole } from "@/lib/guard";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "read.capacity");
  if (guard.denied) return guard.denied;
  const region = request.nextUrl.searchParams.get("region") || undefined;
  try {
    const fleet = await capacityFleet();
    if (region) {
      fleet.assets = fleet.assets.filter((a) => a.region === region);
      fleet.plans = fleet.plans.filter((p) => p.region === region);
      fleet.byService = fleet.byService.filter((s) => fleet.assets.some((a) => a.service === s.key));
    }
    return NextResponse.json(fleet);
  } catch (err) {
    console.error("[capacity] failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
