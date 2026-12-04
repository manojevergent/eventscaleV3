import { NextRequest, NextResponse } from "next/server";
import { getUnitEconomics } from "@/lib/unit-economics";
import { requireRole } from "@/lib/guard";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "read.unit-economics");
  if (guard.denied) return guard.denied;
  return NextResponse.json(await getUnitEconomics());
}
