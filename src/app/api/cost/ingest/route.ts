import { NextRequest, NextResponse } from "next/server";
import { requireRole, auditLog } from "@/lib/guard";
import { enqueueCostRows } from "@/lib/ingest";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "ingest.cost_rows");
  if (guard.denied) return guard.denied;

  let body: { rows?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid json" }, { status: 400 });
  }

  const rows = Array.isArray(body?.rows) ? body.rows : [];
  interface IngestRow {
    timestamp?: unknown;
    resourceId: unknown;
    accountId: unknown;
    service: unknown;
    region?: unknown;
    costUsd: unknown;
  }
  const isRow = (r: unknown): r is IngestRow =>
    !!r && typeof (r as IngestRow).resourceId === "string" && typeof (r as IngestRow).accountId === "string" &&
    typeof (r as IngestRow).service === "string" &&
    (typeof (r as IngestRow).costUsd === "number" || typeof (r as IngestRow).costUsd === "string");
  const valid = rows.filter(isRow).map((r) => ({
      timestamp: String(r.timestamp || new Date().toISOString().slice(0, 19).replace("T", " ")),
      resourceId: String(r.resourceId),
      accountId: String(r.accountId),
      region: String(r.region || "global"),
      service: String(r.service),
      costUsd: Number(r.costUsd),
    }));

  if (!valid.length) {
    return NextResponse.json({ ok: false, error: "no valid rows" }, { status: 400 });
  }

  const result = await enqueueCostRows(valid);

  await auditLog({
    actor: "api",
    role: guard.role,
    action: "ingest.cost_rows",
    resource: "/api/cost/ingest",
    detail: `accepted=${result.accepted} queued=${result.queued}`,
    ip: request.headers.get("x-forwarded-for") || request.headers.get("x-real-ip") || "",
  }).catch(() => {});

  return NextResponse.json({
    ok: true,
    accepted: result.accepted,
    dropped: rows.length - valid.length,
    queued: result.queued,
  });
}
