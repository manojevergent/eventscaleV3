import { NextRequest, NextResponse } from "next/server";
import { meteredUsageForPeriod, regenerateMeteredInvoices } from "@/lib/metering";
import { billingPeriods } from "@/lib/billing";
import { requireRole, auditLog } from "@/lib/guard";

// GET: metered usage for the current period, derived from the real metrics
// ledger + persisted event cost.
// POST: regenerate the current period's invoices from that metered usage.
export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "billing.metering.view");
  if (guard.denied) return guard.denied;
  try {
    const period = request.nextUrl.searchParams.get("period") || billingPeriods()[0];
    const data = await meteredUsageForPeriod(period);
    return NextResponse.json(data);
  } catch (err) {
    console.error("[billing/metering] failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "billing.metering.regenerate");
  if (guard.denied) return guard.denied;
  try {
    const period = billingPeriods()[0];
    const result = await regenerateMeteredInvoices(period);
    await auditLog({
      actor: guard.role || "finance",
      role: guard.role || "finance",
      action: "billing.metering.regenerate",
      resource: "/api/billing/metering",
      detail: `Regenerated ${result.regenerated} invoice(s) from metered usage for ${period}`,
    });
    return NextResponse.json({ ok: true, ...result, period });
  } catch (err) {
    console.error("[billing/metering] regenerate failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
