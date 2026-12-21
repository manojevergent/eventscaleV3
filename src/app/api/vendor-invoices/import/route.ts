import { NextRequest, NextResponse } from "next/server";
import { extractPdfText, detectVendor, parseInvoiceText } from "@/lib/vendor-invoices";
import { requireRole } from "@/lib/guard";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "invoices.update");
  if (guard.denied) return guard.denied;

  let form: FormData;
  try {
    form = await request.formData();
  } catch (err) {
    return NextResponse.json({ ok: false, error: "Expected multipart form upload", detail: String(err) }, { status: 400 });
  }
  const file = form.get("file") as File | null;
  if (!file) return NextResponse.json({ ok: false, error: "No file uploaded (field 'file')" }, { status: 400 });

  const fileName = file.name || "invoice.pdf";
  const buf = Buffer.from(await file.arrayBuffer());

  const text = extractPdfText(buf);
  const vendor = detectVendor(text, fileName);

  let parsed;
  if (text.trim().length > 20 && vendor) {
    parsed = parseInvoiceText(text, vendor);
  } else {
    return NextResponse.json({ ok: false, error: "Could not parse invoice text. Upload a clear PDF or try a different file." }, { status: 400 });
  }

  return NextResponse.json({
    ok: true,
    fileName,
    text: text.slice(0, 3000),
    extracted: parsed,
    source: "parsed",
  });
}
