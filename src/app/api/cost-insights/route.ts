import { NextRequest, NextResponse } from "next/server";
import { requireRole, auditLog } from "@/lib/guard";
import { costInsights } from "@/lib/cost-insights";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "cost-insights.view");
  if (guard.denied) return guard.denied;
  try {
    const days = Math.min(90, Math.max(7, Number(request.nextUrl.searchParams.get("days") || 30)));
    const data = await costInsights(days);
    await auditLog({
      actor: guard.role,
      role: guard.role,
      action: "cost-insights.view",
      resource: "/api/cost-insights",
      detail: days + "d",
      ip: request.headers.get("x-forwarded-for") || "",
    });
    return NextResponse.json({ ok: true, days, ...data });
  } catch (err) {
    console.error("[cost-insights] failed:", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
