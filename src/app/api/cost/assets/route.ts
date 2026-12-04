import { NextRequest, NextResponse } from "next/server";
import { listAssetsCost, getAssetDetail } from "@/lib/assets-cost";
import { requireRole } from "@/lib/guard";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "read.cost");
  if (guard.denied) return guard.denied;
  const sp = request.nextUrl.searchParams;
  const asset = sp.get("asset");
  const filters = {
    provider: sp.get("provider") || undefined,
    service: sp.get("service") || undefined,
    region: sp.get("region") || undefined,
    accountId: sp.get("accountId") || undefined,
    q: sp.get("q") || undefined,
  };

  try {
    if (asset) {
      const [accountId, resourceId] = asset.split("::");
      if (!accountId || !resourceId) return NextResponse.json({ error: "invalid asset key" }, { status: 400 });
      const detail = await getAssetDetail(accountId, resourceId);
      return NextResponse.json(detail);
    }

    const data = await listAssetsCost(filters);

    if (sp.get("format") === "csv") {
      const header = "name,provider,service,region,resource_type,est_monthly_cost,cost_30d,cost_7d,cost_24h,hourly_avg,utilization_pct,event_cost,event_count";
      const lines = data.assets.map((a) =>
        [a.name, a.provider, a.service, a.region, a.resourceType, a.estMonthlyCost, a.cost30d, a.cost7d, a.cost24h, a.hourlyAvg, a.utilization, a.eventCost, a.eventCount].join(",")
      );
      const csv = [header, ...lines].join("\n");
      return new NextResponse(csv, {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="eventscale-assets-cost.csv"',
        },
      });
    }

    return NextResponse.json(data);
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
