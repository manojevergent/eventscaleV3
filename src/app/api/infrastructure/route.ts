import { NextRequest, NextResponse } from "next/server";
import { listAssets } from "@/lib/accounts";
import { requireRole } from "@/lib/guard";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "read.infrastructure");
  if (guard.denied) return guard.denied;
  const accountId = request.nextUrl.searchParams.get("accountId") || undefined;
  const provider = request.nextUrl.searchParams.get("provider") || undefined;

  const assets = await listAssets(accountId, provider);
  const byService: Record<string, number> = {};
  const byProvider: Record<string, number> = {};
  const byRegion: Record<string, number> = {};
  const byType: Record<string, number> = {};
  let estMonthlyCost = 0;

  for (const a of assets) {
    byService[a.service] = (byService[a.service] || 0) + 1;
    byProvider[a.provider] = (byProvider[a.provider] || 0) + 1;
    byRegion[a.region] = (byRegion[a.region] || 0) + 1;
    byType[a.resource_type] = (byType[a.resource_type] || 0) + 1;
    estMonthlyCost += Number(a.est_monthly_cost) || 0;
  }

  return NextResponse.json({
    generatedAt: new Date().toISOString(),
    totalAssets: assets.length,
    estMonthlyCost: Math.round(estMonthlyCost * 100) / 100,
    byService: Object.entries(byService).sort((a, b) => b[1] - a[1]).map(([key, count]) => ({ key, count })),
    byProvider: Object.entries(byProvider).map(([key, count]) => ({ key, count })),
    byRegion: Object.entries(byRegion).sort((a, b) => b[1] - a[1]).map(([key, count]) => ({ key, count })),
    byType: Object.entries(byType).sort((a, b) => b[1] - a[1]).map(([key, count]) => ({ key, count })),
    assets: assets.map((a) => ({
      id: a.id,
      accountId: a.account_id,
      provider: a.provider,
      service: a.service,
      resourceId: a.resource_id,
      region: a.region,
      name: a.name,
      resourceType: a.resource_type,
      metadata: safeJson(a.metadata),
      estMonthlyCost: Number(a.est_monthly_cost) || 0,
      discoveredAt: a.discovered_at,
    })),
  });
}

function safeJson(s: string): Record<string, unknown> {
  try {
    return JSON.parse(s || "{}");
  } catch {
    return {};
  }
}
