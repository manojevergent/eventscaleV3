import { NextRequest, NextResponse } from "next/server";
import { runDunning } from "@/lib/metering";
import { requireRole, auditLog } from "@/lib/guard";

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "billing.dunning.run");
  if (guard.denied) return guard.denied;
  try {
    const result = await runDunning();
    await auditLog({
      actor: guard.role || "finance",
      role: guard.role || "finance",
      action: "billing.dunning.run",
      resource: "/api/billing/dunning",
      detail: `Dunning run: ${result.overdue} overdue, ${result.remindersSent} reminder(s), ${result.lateFeesApplied} late fee(s) (smtp: ${result.smtp})`,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error("[billing/dunning] failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
