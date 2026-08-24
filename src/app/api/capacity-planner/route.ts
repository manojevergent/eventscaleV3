import { NextRequest, NextResponse } from "next/server";
import { requireRole, auditLog } from "@/lib/guard";
import { planCapacity, DEFAULT_FACTORS, EVENT_PRESETS, defaultFleet, type PlannerInput, type DbEngine, type FleetNode } from "@/lib/capacity-planner";
import { fetchCapacityInventory } from "@/lib/aws-capacity";

function safeNum(v: unknown, d: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

export async function GET(request: NextRequest) {
  const role = await requireRole(request, "capacity-planner.view");
  if ("denied" in role) return role.denied;

  const engine = (request.nextUrl.searchParams.get("engine") || "tidb") as DbEngine;
  const region = request.nextUrl.searchParams.get("region") || "us-east-1";
  const inventory = await fetchCapacityInventory(engine, [region]);

  const fleet = inventory.fleet.length ? inventory.fleet : defaultFleet(engine);
  const input: PlannerInput = {
    eventName: "Sports Final",
    engine,
    concurrency: 2_000_000,
    requestsPerConcurrentPerSec: 0.05,
    queriesPerRequest: 8,
    readRatio: 0.85,
    headroomPct: 25,
    awsMultiAz: true,
    fleet,
  };
  const plan = planCapacity(input);

  return NextResponse.json({
    generatedAt: new Date().toISOString(),
    presets: EVENT_PRESETS,
    defaultFactors: DEFAULT_FACTORS,
    inventory: { ...inventory, instances: inventory.instances.length ? inventory.instances.slice(0, 30) : [] },
    engineOptions: ["tidb", "aurora", "rds"],
    input,
    plan,
  });
}

export async function POST(request: NextRequest) {
  const role = await requireRole(request, "capacity-planner.plan");
  if ("denied" in role) return role.denied;

  try {
    const body = await request.json();
    const engine = (body.engine || "tidb") as DbEngine;
    const headroomPct = safeNum(body.headroomPct, 25);
    const fleet: FleetNode[] = Array.isArray(body.fleet)
      ? body.fleet
      : await (async () => (await fetchCapacityInventory(engine, [body.region || "us-east-1"])).fleet)();

    const input: PlannerInput = {
      eventName: String(body.eventName || "Custom Event"),
      engine,
      concurrency: Math.max(1, safeNum(body.concurrency, 1_000_000)),
      requestsPerConcurrentPerSec: safeNum(body.requestsPerConcurrentPerSec, 0.05),
      queriesPerRequest: safeNum(body.queriesPerRequest, 8),
      readRatio: Math.min(1, Math.max(0, safeNum(body.readRatio, 0.85))),
      headroomPct: Math.min(60, Math.max(0, headroomPct)),
      factors: body.factors || undefined,
      fleet,
      awsMultiAz: body.awsMultiAz !== false,
    };

    if (headroomPct < 20) {
      input.headroomPct = headroomPct; // allow, but flag in insights
    }

    const result = planCapacity(input);
    result.insights.unshift(
      headroomPct < 20
        ? `Warning: headroom below the 20% recommended floor. Consider 20–25% for safe peak handling.`
        : headroomPct > 30
          ? `Note: headroom above 30% increases idle capacity cost. 20–25% is the recommended band.`
          : "",
    );

    await auditLog({
      actor: role.role || "unknown",
      role: role.role || "unknown",
      action: "capacity-planner.plan",
      resource: "/api/capacity-planner",
      detail: `Planned ${input.eventName} (${engine}, ${input.concurrency.toLocaleString()} concurrent, ${input.headroomPct}% headroom) → ${result.summary.deltaInstances >= 0 ? "+" : ""}${result.summary.deltaInstances} instances`,
    });

    return NextResponse.json({ ok: true, result });
  } catch (err) {
    console.error("[capacity-planner] POST failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
