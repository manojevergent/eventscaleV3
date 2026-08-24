import { NextRequest, NextResponse } from "next/server";
import { requireRole, auditLog } from "@/lib/guard";
import { getRetentionConfig, applyRetentionConfig, clampDays } from "@/lib/retention";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "retention.view");
  if (guard.denied) return guard.denied;
  const config = await getRetentionConfig();
  return NextResponse.json({ config });
}

export async function PUT(request: NextRequest) {
  const guard = await requireRole(request, "retention.update");
  if (guard.denied) return guard.denied;
  const body = await request.json().catch(() => ({}));
  const cfg = {
    metricsDays: clampDays(Number(body.metricsDays ?? NaN)),
    costDays: clampDays(Number(body.costDays ?? NaN)),
    assetsDays: clampDays(Number(body.assetsDays ?? NaN)),
    logsDays: clampDays(Number(body.logsDays ?? NaN)),
    tracesDays: clampDays(Number(body.tracesDays ?? NaN)),
  };
  const result = await applyRetentionConfig(cfg);
  await auditLog({
    actor: guard.role,
    role: guard.role,
    action: "retention.update",
    resource: "/api/settings/retention",
    detail: `${cfg.metricsDays}d metrics, ${cfg.costDays}d cost, ${cfg.assetsDays}d assets, ${cfg.logsDays}d logs, ${cfg.tracesDays}d traces`,
    ip: request.headers.get("x-forwarded-for") || "",
  });
  return NextResponse.json({ ok: result.skipped.length === 0, config: cfg, applied: result.applied, skipped: result.skipped });
}
