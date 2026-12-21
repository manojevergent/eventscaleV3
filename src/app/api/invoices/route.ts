import { NextRequest, NextResponse } from "next/server";
import { listInvoices, updateInvoiceStatus } from "@/lib/billing";
import { requireRole, auditLog } from "@/lib/guard";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "invoices.view");
  if (guard.denied) return guard.denied;
  const sp = request.nextUrl.searchParams;
  const filters = {
    status: sp.get("status") || undefined,
    customer: sp.get("customer") || undefined,
    q: sp.get("q") || undefined,
    limit: Number(sp.get("limit") || 2000),
  };
  try {
    const invoices = await listInvoices(filters);
    const outstanding = invoices.filter((i) => i.status === "issued" || i.status === "overdue").reduce((a, i) => a + i.total, 0);
    const overdue = invoices.filter((i) => i.status === "overdue").reduce((a, i) => a + i.total, 0);
    const customers = Array.from(new Set(invoices.map((i) => i.customer))).sort();
    return NextResponse.json({ invoices, customers, summary: { total: invoices.length, outstanding, overdue } }, { status: 200 });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "invoices.update");
  if (guard.denied) return guard.denied;
  const body = await request.json().catch(() => ({}));
  const { id, status, paidAt } = body;
  if (!id || !status) {
    return NextResponse.json({ ok: false, error: "id and status are required" }, { status: 400 });
  }
  try {
    const invoice = await updateInvoiceStatus(id, status, paidAt);
    await auditLog({
      actor: guard.role,
      role: guard.role,
      action: "invoices.update",
      resource: "/api/invoices",
      detail: id + " -> " + status,
      ip: request.headers.get("x-forwarded-for") || "",
    });
    return NextResponse.json({ ok: true, invoice });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
