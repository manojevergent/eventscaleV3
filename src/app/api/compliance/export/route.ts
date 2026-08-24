import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { clickhouse } from "@/lib/clickhouse";
import { createHash } from "crypto";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "audit.view" as any);
  if (guard.denied) {
    const role = guard.role;
    if (role !== "admin" && role !== "finance") return guard.denied;
  }

  try {
    const res = await clickhouse.query({
      query: `SELECT timestamp, actor, role, action, resource, detail, status FROM eventscale.audit_log ORDER BY timestamp DESC LIMIT 500`,
      format: "JSONEachRow",
    });
    const auditRows = (await res.json()) as Array<Record<string, unknown>>;

    const packageContent = JSON.stringify({
      standard: "SOC2 Type II / ISO 27001 Compliance Audit Export",
      generatedAt: new Date().toISOString(),
      organization: "EventScale Enterprise",
      totalAuditEvents: auditRows.length,
      auditLogs: auditRows,
    }, null, 2);

    const checksum = createHash("sha256").update(packageContent).digest("hex");

    if (request.nextUrl.searchParams.get("format") === "json") {
      return new NextResponse(JSON.stringify({ ok: true, checksum, package: JSON.parse(packageContent) }, null, 2), {
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": 'attachment; filename="eventscale-compliance-audit.json"',
          "X-SHA256-Checksum": checksum,
        },
      });
    }

    return NextResponse.json({
      ok: true,
      standard: "SOC2 Type II / ISO 27001",
      generatedAt: new Date().toISOString(),
      sha256Checksum: checksum,
      eventsCount: auditRows.length,
      sampleEvents: auditRows.slice(0, 20),
    });
  } catch (err) {
    console.error("[api/compliance/export] failed:", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
