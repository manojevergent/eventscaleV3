import { NextRequest, NextResponse } from "next/server";
import { chargebackForPeriod, regenerateMeteredInvoices } from "@/lib/metering";
import { billingPeriods } from "@/lib/billing";
import { requireRole, auditLog } from "@/lib/guard";

// Anomaly-driven revenue chargeback. GET returns the chargeback preview for the
// period (which detected events bill to which customer at what rate). POST
// regenerates the current period's invoices so the chargeback becomes a real
// line item — which the dunning workflow then collects like any other overdue
// invoice.
export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "billing.metering.view");
  if (guard.denied) return guard.denied;
  try {
    const period = request.nextUrl.searchParams.get("period") || billingPeriods()[0];
    const data = await chargebackForPeriod(period);
    return NextResponse.json(data);
  } catch (err) {
    console.error("[billing/chargeback] failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "billing.metering.regenerate");
  if (guard.denied) return guard.denied;
  try {
    const period = billingPeriods()[0];
    const chargeback = await chargebackForPeriod(period);
    const result = await regenerateMeteredInvoices(period);
    await auditLog({
      actor: guard.role || "finance",
      role: guard.role || "finance",
      action: "billing.chargeback.apply",
      resource: "/api/billing/chargeback",
      detail: `Applied anomaly chargeback: ${chargeback.totals.events} event(s) → ${fmt(chargeback.totals.amount)} across ${chargeback.byCustomer.length} customer(s) for ${period}`,
    });
    return NextResponse.json({ ok: true, period, chargeback, regenerated: result.regenerated });
  } catch (err) {
    console.error("[billing/chargeback] apply failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

function fmt(n: number): string {
  return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}
