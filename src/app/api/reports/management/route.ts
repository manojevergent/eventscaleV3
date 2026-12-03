import { NextRequest, NextResponse } from "next/server";
import { requireRole, auditLog } from "@/lib/guard";
import { buildManagementReport, managementReportToCsv, managementReportToSummaryCsv } from "@/lib/management-report";
import { cachedJson } from "@/lib/http-cache";

// GET /api/reports/management?year=2026[&format=csv]
// Executive cost matrix: Customer × Region × Month with No Event and
// Optimization sections and a reconciling Total row.
export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "reports.view");
  if (guard.denied) return guard.denied;

  try {
    const sp = request.nextUrl.searchParams;
    const year = Number(sp.get("year")) || undefined;
    const report = await buildManagementReport(year);

    await auditLog({
      actor: guard.role,
      role: guard.role,
      action: "reports.management",
      resource: "/api/reports/management",
      detail: `Management report ${report.year} (delta ${report.totals.delta})`,
      ip: request.headers.get("x-forwarded-for") || "",
    });

    if (sp.get("format") === "csv") {
      return new NextResponse("\uFEFF" + managementReportToCsv(report), {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="management-cost-report-${report.year}.csv"`,
        },
      });
    }
    if (sp.get("format") === "csv-summary") {
      return new NextResponse("\uFEFF" + managementReportToSummaryCsv(report), {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="management-cost-report-${report.year}-summary.csv"`,
        },
      });
    }

    return cachedJson({ ok: true, ...report }, 60);
  } catch (err) {
    console.error("[api/reports/management] failed:", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
