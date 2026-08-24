import { NextRequest, NextResponse } from "next/server";
import {
  getRegionLevelDrilldown,
  getCustomerLevelDrilldown,
  getHourlyLevelDrilldown,
  type DrillLevel,
} from "@/lib/region-customer-drilldown";
import { requireRole } from "@/lib/guard";

// GET /api/cost/region-drilldown
// Supports 3-level hierarchical drilldown:
// 1. level=region (default) -> All regions with spend, customer counts, regional timeseries, and data table.
// 2. level=customer&region=us-east-1 -> Customers in that region with attributed spend, timeseries, and data table.
// 3. level=hourly&region=us-east-1&customer=DTV -> Hourly cost breakdown with timeseries and ledger data table.

// TTL cache: cost data changes at most daily; avoid re-paying the multi-query
// aggregation on every drill interaction.
const CACHE_TTL_MS = 120_000;
const MAX_CACHE_SIZE = 64;
const drilldownCache = new Map<string, { ts: number; value: Promise<unknown> }>();

function cached(key: string, build: () => Promise<unknown>): Promise<unknown> {
  const hit = drilldownCache.get(key);
  if (hit && Date.now() - hit.ts < CACHE_TTL_MS) return hit.value;
  const value = build().catch((err) => {
    drilldownCache.delete(key);
    throw err;
  });
  drilldownCache.set(key, { ts: Date.now(), value });
  if (drilldownCache.size > MAX_CACHE_SIZE) {
    let oldestKey: string | null = null;
    let oldestTs = Infinity;
    for (const [k, v] of drilldownCache) {
      if (v.ts < oldestTs) {
        oldestTs = v.ts;
        oldestKey = k;
      }
    }
    if (oldestKey) drilldownCache.delete(oldestKey);
  }
  return value;
}

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "cost.view");
  if (guard.denied) return guard.denied;

  try {
    const sp = request.nextUrl.searchParams;
    const levelRaw = (sp.get("level") || "region").toLowerCase() as DrillLevel;
    const region = sp.get("region") || "";
    const customer = sp.get("customer") || "";
    const days = Math.max(1, Math.min(3650, Number(sp.get("days") || 30)));
    const from = sp.get("from") || undefined;
    const to = sp.get("to") || undefined;
    const granularity = (sp.get("granularity") === "hourly" || sp.get("granularity") === "daily"
      ? sp.get("granularity")
      : "auto") as "hourly" | "daily" | "auto";

    const cacheKey = JSON.stringify({ levelRaw, region, customer, days, from, to, granularity });

    if (levelRaw === "hourly" && region && customer) {
      const payload = await cached(cacheKey, () => getHourlyLevelDrilldown(region, customer, days, from, to, granularity));
      return NextResponse.json(payload);
    }

    if (levelRaw === "customer" && region) {
      const payload = await cached(cacheKey, () => getCustomerLevelDrilldown(region, days, from, to, granularity));
      return NextResponse.json(payload);
    }

    const payload = await cached(cacheKey, () => getRegionLevelDrilldown(days, from, to, granularity));
    return NextResponse.json(payload);
  } catch (err) {
    console.error("[api/cost/region-drilldown] error:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
