import { NextRequest, NextResponse } from "next/server";
import { requireRole, auditLog } from "@/lib/guard";
import { generatePdfReport } from "@/lib/pdf-report";

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "export.pdf");
  if (guard.denied) return guard.denied;
  try {
    const body = await request.json().catch(() => ({}));
    const section = String(body.section || "overview");
    const period = String(body.period || "7d");
    const title = body.title ? String(body.title) : undefined;
    const subtitle = body.subtitle ? String(body.subtitle) : undefined;

    const report = await generatePdfReport({ section, period, title, subtitle });

    await auditLog({
      actor: guard.role,
      role: guard.role,
      action: "export.pdf",
      resource: "/api/export/pdf",
      detail: `${section} / ${period}`,
      ip: request.headers.get("x-forwarded-for") || "",
    });

    return new NextResponse(new Uint8Array(report.buffer), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${report.filename}"`,
        "X-Report-Pages": String(report.pageCount),
      },
    });
  } catch (err) {
    console.error("[export/pdf] failed:", err);
    return NextResponse.json(
      { error: "PDF export failed", detail: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
