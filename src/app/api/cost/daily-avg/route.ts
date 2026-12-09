import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { cachedJson } from "@/lib/http-cache";
import { getDailyCostSummary } from "@/lib/daily-cost-summary";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "cost.view");
  if (guard.denied) return guard.denied;
  const days = Math.max(7, Math.min(365, Number(request.nextUrl.searchParams.get("days") || 30)));
  try {
    const data = await getDailyCostSummary(days);
    return cachedJson(data, 30);
  } catch (err) {
    console.error("[cost/daily-avg] failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
