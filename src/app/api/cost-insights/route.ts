import { NextRequest, NextResponse } from "next/server";
import { requireRole, auditLog } from "@/lib/guard";
import { costInsights } from "@/lib/cost-insights";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "cost-insights.view");
  if (guard.denied) return guard.denied;
  try {
    const sp = request.nextUrl.searchParams;
    const days = Math.min(365, Math.max(1, Number(sp.get("days") || 30)));
    const from = sp.get("from") || undefined;
    const to = sp.get("to") || undefined;
    const data = await costInsights(days, from, to);
    await auditLog({
      actor: guard.role,
      role: guard.role,
      action: "cost-insights.view",
      resource: "/api/cost-insights",
      detail: from && to ? `${from}..${to}` : days + "d",
      ip: request.headers.get("x-forwarded-for") || "",
    });
    return NextResponse.json({ ok: true, days, from, to, ...data });
  } catch (err) {
    console.error("[cost-insights] failed:", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
