import { NextRequest, NextResponse } from "next/server";
import { getBillingOverview } from "@/lib/billing";
import { requireRole } from "@/lib/guard";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "billing.view");
  if (guard.denied) return guard.denied;
  try {
    const data = await getBillingOverview();
    return NextResponse.json(data);
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
