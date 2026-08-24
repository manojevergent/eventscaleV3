import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { listCommitments, syncCommitments } from "@/lib/commitments";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "commitments.view");
  if (guard.denied) return guard.denied;
  return NextResponse.json({ ok: true, items: await listCommitments() });
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "commitments.sync");
  if (guard.denied) return guard.denied;
  const n = await syncCommitments();
  return NextResponse.json({ ok: true, synced: n, items: await listCommitments() });
}
