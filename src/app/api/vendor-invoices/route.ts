import { NextRequest, NextResponse } from "next/server";
import { listVendorInvoices, insertVendorInvoice, deleteVendorInvoice, vendorSummary, VENDORS } from "@/lib/vendor-invoices";
import { requireRole, auditLog } from "@/lib/guard";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "invoices.view");
  if (guard.denied) return guard.denied;
  const sp = request.nextUrl.searchParams;
  try {
    const invoices = await listVendorInvoices({
      vendor: sp.get("vendor") || undefined,
      status: sp.get("status") || undefined,
      period: sp.get("period") || undefined,
      q: sp.get("q") || undefined,
      limit: Number(sp.get("limit") || 2000),
    });
    return NextResponse.json({ invoices, summary: vendorSummary(invoices), vendors: VENDORS }, { status: 200 });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "invoices.update");
  if (guard.denied) return guard.denied;
  const body = await request.json().catch(() => ({}));
  const { vendorKey, invoiceNo, period, currency, subtotal, tax, total, status, issuedAt, dueDate, paidAt, lineItems, source, pdfName } = body;
  if (!vendorKey || !invoiceNo) {
    return NextResponse.json({ ok: false, error: "vendorKey and invoiceNo are required" }, { status: 400 });
  }
  try {
    const invoice = await insertVendorInvoice({
      vendorKey,
      invoiceNo,
      period,
      currency,
      subtotal: Number(subtotal) || 0,
      tax: Number(tax) || 0,
      total: Number(total) || 0,
      status,
      issuedAt: issuedAt || new Date().toISOString(),
      dueDate,
      paidAt,
      lineItems: Array.isArray(lineItems) ? lineItems : [],
      source: source || "manual",
      pdfName,
    });
    await auditLog({
      actor: guard.role,
      role: guard.role,
      action: "invoices.vendor.import",
      resource: "/api/vendor-invoices",
      detail: "Imported " + invoiceNo + " from " + vendorKey + " (" + total + ")",
      ip: request.headers.get("x-forwarded-for") || "",
    });
    return NextResponse.json({ ok: true, invoice }, { status: 200 });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const guard = await requireRole(request, "invoices.update");
  if (guard.denied) return guard.denied;
  const id = request.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ ok: false, error: "id is required" }, { status: 400 });
  try {
    await deleteVendorInvoice(id);
    await auditLog({
      actor: guard.role,
      role: guard.role,
      action: "invoices.vendor.delete",
      resource: "/api/vendor-invoices",
      detail: "Deleted vendor invoice " + id,
      ip: request.headers.get("x-forwarded-for") || "",
    });
    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
