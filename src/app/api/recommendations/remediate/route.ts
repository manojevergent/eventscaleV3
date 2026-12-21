import { NextRequest, NextResponse } from "next/server";
import { requireRole, auditLog } from "@/lib/guard";
import { requestRemediation } from "@/lib/remediation";

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "recommendations.update");
  if (guard.denied) return guard.denied;

  try {
    const body = await request.json();
    const recommendationId = String(body.recommendationId || "");
    const action = String(body.action || "stop");
    const resourceId = String(body.resourceId || "");
    if (!recommendationId) {
      return NextResponse.json({ ok: false, error: "recommendationId is required" }, { status: 400 });
    }
    const id = await requestRemediation({
      recommendationId,
      resourceId,
      action,
      accountId: body.accountId,
      requestedBy: guard.name || guard.role,
      detail: "Queued from recommendations UI (dry-run until a second user approves).",
    });
    await auditLog({
      actor: guard.name || guard.role,
      role: guard.role,
      action: "remediation.request",
      resource: "/api/recommendations/remediate",
      detail: id,
    });
    return NextResponse.json({
      ok: true,
      id,
      message: "Remediation queued for two-person approval. A different user must approve before any cloud action runs.",
    });
  } catch (err) {
    console.error("[api/remediate] failed:", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
