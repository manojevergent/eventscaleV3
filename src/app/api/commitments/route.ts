import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { listCommitments, listCommitmentRecommendations, syncCommitments, syncCommitmentRecommendations } from "@/lib/commitments";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "commitments.view");
  if (guard.denied) return guard.denied;
  const [items, recommendations] = await Promise.all([listCommitments(), listCommitmentRecommendations()]);
  return NextResponse.json({ ok: true, items, recommendations });
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "commitments.sync");
  if (guard.denied) return guard.denied;
  const [n, recN] = await Promise.all([syncCommitments(), syncCommitmentRecommendations()]);
  const [items, recommendations] = await Promise.all([listCommitments(), listCommitmentRecommendations()]);
  return NextResponse.json({ ok: true, synced: n, recommendationsSynced: recN, items, recommendations });
}
