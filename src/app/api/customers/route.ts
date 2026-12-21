import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { deleteCustomer, listCustomerRecords, upsertCustomer } from "@/lib/customer-assets";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "customers.view");
  if (guard.denied) return guard.denied;
  return NextResponse.json({ ok: true, customers: await listCustomerRecords() });
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "customers.update");
  if (guard.denied) return guard.denied;
  const body = await request.json().catch(() => ({}));
  try {
    const aliases = Array.isArray(body.aliases)
      ? body.aliases
      : String(body.aliases || "")
          .split(/[,;]+/)
          .map((s: string) => s.trim())
          .filter(Boolean);
    const customer = await upsertCustomer({ id: body.id, name: String(body.name || ""), aliases });
    return NextResponse.json({ ok: true, customer });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err) }, { status: 400 });
  }
}

export async function DELETE(request: NextRequest) {
  const guard = await requireRole(request, "customers.delete");
  if (guard.denied) return guard.denied;
  const id = request.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ ok: false, error: "id required" }, { status: 400 });
  await deleteCustomer(id);
  return NextResponse.json({ ok: true });
}
