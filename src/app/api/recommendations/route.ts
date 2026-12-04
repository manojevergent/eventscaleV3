import { NextRequest, NextResponse } from "next/server";
import { listRecommendations } from "@/lib/recommendations";
import { requireRole } from "@/lib/guard";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "read.recommendations");
  if (guard.denied) return guard.denied;
  const data = await listRecommendations();
  return NextResponse.json(data);
}
