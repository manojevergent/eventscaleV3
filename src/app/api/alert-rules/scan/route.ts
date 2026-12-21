import { NextRequest, NextResponse } from "next/server";
import { runAlertEvaluation } from "@/lib/alert-engine";
import { requireRole, auditLog } from "@/lib/guard";

// POST: evaluate all enabled rules against the live ledgers, fire/resolve
// events, and deliver via each rule's channels.
export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "alert.rules.run");
  if (guard.denied) return guard.denied;
  try {
    const result = await runAlertEvaluation();
    await auditLog({
      actor: guard.role || "admin",
      role: guard.role || "admin",
      action: "alert.rules.scan",
      resource: "/api/alert-rules/scan",
      detail: `Alert scan: ${result.evaluated} rules evaluated, ${result.fired} fired, ${result.resolved} resolved, ${result.delivered} channel delivery(ies)`,
    });
    return NextResponse.json({ ...result });
  } catch (err) {
    console.error("[alert-rules/scan] failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
