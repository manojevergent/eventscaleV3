import { NextRequest, NextResponse } from "next/server";
import { requireRole, auditLog } from "@/lib/guard";
import { fetchCapacityInventory } from "@/lib/aws-capacity";
import { isAwsConfigured } from "@/lib/providers/aws";
import { listAccounts } from "@/lib/accounts";
import type { DbEngine } from "@/lib/capacity-planner";

export async function POST(request: NextRequest) {
  const role = await requireRole(request, "capacity-planner.sync");
  if ("denied" in role) return role.denied;

  try {
    const body = await request.json().catch(() => ({}));
    const engine = (body.engine || "tidb") as DbEngine;
    const region = body.region || "us-east-1";

    const accounts = await listAccounts(true);
    const aws = accounts.find((a) => a.provider === "aws");
    const config = aws?.config;

    if (!config || !isAwsConfigured(config)) {
      return NextResponse.json({ ok: false, error: "No live AWS account connected. Add credentials under Settings → Provider accounts." }, { status: 400 });
    }

    const inventory = await fetchCapacityInventory(engine, [region], true, config);

    await auditLog({
      actor: role.role || "unknown",
      role: role.role || "unknown",
      action: "capacity-planner.sync",
      resource: "/api/capacity-planner/sync",
      detail: `Refreshed AWS inventory via SDK: ${inventory.instances.length} instances (${inventory.source})`,
    });

    return NextResponse.json({ ok: true, inventory });
  } catch (err) {
    console.error("[capacity-planner/sync] failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
