import { NextRequest, NextResponse } from "next/server";
import { listRules, upsertRule, toggleRule, deleteRule, RULE_METRICS, OPERATORS } from "@/lib/alert-rules";
import { requireRole, auditLog } from "@/lib/guard";

// GET: list rules + the metric catalog the form needs.
// POST: create/update a rule. PATCH: enable/disable. DELETE: remove.
export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "alert.rules.view");
  if (guard.denied) return guard.denied;
  try {
    const rules = await listRules();
    return NextResponse.json({ rules, metrics: RULE_METRICS, operators: OPERATORS });
  } catch (err) {
    console.error("[alert-rules] list failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "alert.rules.manage");
  if (guard.denied) return guard.denied;
  try {
    const body = await request.json().catch(() => ({}));
    const rule = await upsertRule(body);
    await auditLog({
      actor: guard.role || "admin",
      role: guard.role || "admin",
      action: "alert.rules.upsert",
      resource: "/api/alert-rules",
      detail: `Rule '${rule.name}' (${rule.metric} ${rule.operator} ${rule.threshold}) upserted`,
    });
    return NextResponse.json({ rule });
  } catch (err) {
    console.error("[alert-rules] upsert failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const guard = await requireRole(request, "alert.rules.manage");
  if (guard.denied) return guard.denied;
  try {
    const { id, enabled } = await request.json().catch(() => ({}));
    if (!id) return NextResponse.json({ error: "Missing rule id" }, { status: 400 });
    await toggleRule(id, Boolean(enabled));
    await auditLog({
      actor: guard.role || "admin",
      role: guard.role || "admin",
      action: "alert.rules.toggle",
      resource: "/api/alert-rules",
      detail: `Rule ${id} ${enabled ? "enabled" : "disabled"}`,
    });
    return NextResponse.json({ ok: true, id, enabled: Boolean(enabled) });
  } catch (err) {
    console.error("[alert-rules] toggle failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const guard = await requireRole(request, "alert.rules.manage");
  if (guard.denied) return guard.denied;
  try {
    const id = request.nextUrl.searchParams.get("id");
    if (!id) return NextResponse.json({ error: "Missing rule id" }, { status: 400 });
    await deleteRule(id);
    await auditLog({
      actor: guard.role || "admin",
      role: guard.role || "admin",
      action: "alert.rules.delete",
      resource: "/api/alert-rules",
      detail: `Rule ${id} deleted`,
    });
    return NextResponse.json({ ok: true, id });
  } catch (err) {
    console.error("[alert-rules] delete failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
