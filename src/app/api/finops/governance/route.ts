import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { getRootCausePaths, getChargebackAllocations, getAnomalyBlastRadiuses, getCustomerMappingReport, generateExecutiveBriefing } from "@/lib/finops-governance";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "capacity-planner.view");
  if (guard.denied) return guard.denied;

  try {
    const [rootCausePaths, chargeback, blastRadius, customerMapping, briefing] = await Promise.all([
      getRootCausePaths(),
      getChargebackAllocations(),
      getAnomalyBlastRadiuses(),
      getCustomerMappingReport(),
      generateExecutiveBriefing(),
    ]);

    return NextResponse.json({
      ok: true,
      rootCausePaths,
      chargeback,
      blastRadius,
      customerMapping,
      briefing,
    });
  } catch (err) {
    console.error("[api/finops/governance] failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
