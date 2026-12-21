import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { applyAutoLinks, importMappingCsv, linkAssets, mappingBoard, mappingToCsv, unlinkAssets } from "@/lib/customer-assets";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "customers.view");
  if (guard.denied) return guard.denied;
  let board;
  try { board = await mappingBoard(); }
  catch (err) { return NextResponse.json({ ok: false, error: String(err) }, { status: 500 }); }
  if (request.nextUrl.searchParams.get("format") === "csv") {
    return new NextResponse(mappingToCsv(board), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="assets-mapping.csv"',
      },
    });
  }
  return NextResponse.json({ ok: true, ...board });
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "customers.update");
  if (guard.denied) return guard.denied;
  const ctype = request.headers.get("content-type") || "";
  try {
    if (ctype.includes("text/csv") || ctype.includes("text/plain")) {
      const csv = await request.text();
      const result = await importMappingCsv(csv);
      return NextResponse.json({ ok: true, ...result, ...(await mappingBoard()) });
    }
    const body = await request.json().catch(() => ({}));
    const op = String(body.op || "link");
    if (op === "auto") {
      const result = await applyAutoLinks();
      return NextResponse.json({ ok: true, ...result, ...(await mappingBoard()) });
    }
    if (op === "import") {
      const result = await importMappingCsv(String(body.csv || ""));
      return NextResponse.json({ ok: true, ...result, ...(await mappingBoard()) });
    }
    const assetIds = Array.isArray(body.assetIds) ? body.assetIds.map(String).filter(Boolean) : [];
    if (!assetIds.length) return NextResponse.json({ ok: false, error: "Select at least one asset" }, { status: 400 });
    if (op === "unlink") {
      await unlinkAssets(assetIds);
      return NextResponse.json({ ok: true, ...(await mappingBoard()) });
    }
    await linkAssets({ assetIds, customerId: String(body.customerId || ""), source: "manual", matchedOn: "manual" });
    return NextResponse.json({ ok: true, ...(await mappingBoard()) });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err) }, { status: 400 });
  }
}
