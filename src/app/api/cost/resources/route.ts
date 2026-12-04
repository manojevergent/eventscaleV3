import { NextRequest, NextResponse } from "next/server";
import { listAssets } from "@/lib/accounts";
import { hourlyResourceCost } from "@/lib/mock";
import { isMockEnabled } from "@/lib/mock-mode";
import { hoursInMonth } from "@/lib/instance-catalog";
import { requireRole } from "@/lib/guard";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "read.cost");
  if (guard.denied) return guard.denied;
  const sp = request.nextUrl.searchParams;
  const accountId = sp.get("accountId") || undefined;
  const service = sp.get("service") || undefined;
  const hours = Math.min(168, Math.max(24, Number(sp.get("hours") || 48)));

  let assets = await listAssets(accountId, service === "New Relic" ? "newrelic" : undefined);
  if (service && service !== "New Relic") {
    assets = assets.filter((a) => a.service === service);
  }
  if (accountId) assets = assets.filter((a) => a.account_id === accountId);

  if (assets.length === 0 && service && isMockEnabled()) {
    // No synced assets yet — generate a plausible set for the drill-down.
    assets = generateFallbackAssets(service, accountId || "aws-demo");
  }
  assets = assets.slice(0, 60);

  const nowHour = Math.floor(Date.now() / 3600000);
  const resources = assets.map((a) => {
    const monthly = isMockEnabled() && !a.est_monthly_cost ? seededFallback(a.resource_id) : Number(a.est_monthly_cost) || 0;
    const hourlyAvg = monthly / hoursInMonth();
    const points = [];
    let total = 0;
    for (let h = hours - 1; h >= 0; h--) {
      const idx = nowHour - h;
      const v = isMockEnabled() ? hourlyResourceCost((accountId || a.account_id) + ":" + a.resource_id, idx, hourlyAvg) : 0;
      total += v;
      points.push({ time: new Date(idx * 3600000).toISOString(), value: Math.round(v * 10000) / 10000 });
    }
    return {
      resourceId: a.resource_id,
      name: a.name,
      resourceType: a.resource_type,
      service: a.service,
      region: a.region,
      provider: a.provider,
      metadata: safeJson(a.metadata),
      estMonthlyCost: Math.round(monthly * 100) / 100,
      total: Math.round(total * 100) / 100,
      hourly: points,
    };
  });

  return NextResponse.json({
    hours,
    totalResources: resources.length,
    totalCost: Math.round(resources.reduce((a, r) => a + r.total, 0) * 100) / 100,
    resources,
  });
}

interface FallbackAsset {
  resource_id: string;
  name: string;
  resource_type: string;
  service: string;
  region: string;
  provider: string;
  account_id: string;
  est_monthly_cost: number;
  metadata: string;
}

function seededFallback(resourceId: string): number {
  const { seeded } = require("@/lib/mock") as typeof import("@/lib/mock");
  return seeded(resourceId).float(5, 200);
}

function generateFallbackAssets(service: string, accountId: string): FallbackAsset[] {
  const { seeded } = require("@/lib/mock") as typeof import("@/lib/mock");
  const rnd = seeded(accountId + ":" + service);
  const n = rnd.int(4, 10);
  const types: Record<string, string[]> = {
    AmazonEC2: ["t3.medium", "m5.large", "c5.xlarge"],
    AmazonRDS: ["db.t3.medium", "db.m5.large"],
    AmazonS3: ["Bucket"],
    AWSLambda: ["Function"],
    AmazonDynamoDB: ["Table"],
    "Compute Engine": ["n1-standard-2", "n2-standard-4"],
  };
  const opts = types[service] || ["instance"];
  const out = [];
  for (let i = 0; i < n; i++) {
    const id = service.replace(/\W+/g, "").toLowerCase() + "-" + rnd.int(1000, 9999);
    out.push({
      resource_id: id,
      name: id,
      resource_type: rnd.pick(opts),
      service,
      region: rnd.pick(["us-east-1", "us-west-2", "eu-west-1"]),
      provider: "aws",
      account_id: accountId,
      est_monthly_cost: rnd.float(5, 220),
      metadata: "{}",
    });
  }
  return out;
}

function safeJson(s: string): Record<string, unknown> {
  try {
    return JSON.parse(s || "{}");
  } catch {
    return {};
  }
}
