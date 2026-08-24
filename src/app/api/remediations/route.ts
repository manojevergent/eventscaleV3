import { NextRequest, NextResponse } from "next/server";
import { requireRole, auditLog } from "@/lib/guard";
import { approveRemediation, executeRemediation, listRemediations, requestRemediation } from "@/lib/remediation";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "remediations.view");
  if (guard.denied) return guard.denied;
  return NextResponse.json({ ok: true, items: await listRemediations() });
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "remediations.update");
  if (guard.denied) return guard.denied;
  const body = await request.json().catch(() => ({}));
  const action = String(body.op || "request");
  const actor = guard.name || guard.role;
  try {
    if (action === "request") {
      const id = await requestRemediation({
        recommendationId: String(body.recommendationId || ""),
        resourceId: String(body.resourceId || ""),
        action: String(body.action || "stop"),
        accountId: body.accountId,
        requestedBy: actor,
        detail: body.detail,
      });
      await auditLog({ actor, role: guard.role, action: "remediation.request", resource: "/api/remediations", detail: id });
      return NextResponse.json({ ok: true, id });
    }
    if (action === "approve") {
      await approveRemediation(String(body.id), actor);
      await auditLog({ actor, role: guard.role, action: "remediation.approve", resource: "/api/remediations", detail: String(body.id) });
      return NextResponse.json({ ok: true });
    }
    if (action === "execute") {
      const detail = await executeRemediation(String(body.id), actor);
      await auditLog({ actor, role: guard.role, action: "remediation.execute", resource: "/api/remediations", detail });
      return NextResponse.json({ ok: true, detail });
    }
    return NextResponse.json({ ok: false, error: "Unknown op" }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err) }, { status: 400 });
  }
}
