import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { listCommitments } from "@/lib/commitments";
import { mappingBoard } from "@/lib/customer-assets";
import { focusHasData } from "@/lib/focus";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "v1.cost");
  if (guard.denied) return guard.denied;
  const [commitments, mapping, focus] = await Promise.all([listCommitments(), mappingBoard(), focusHasData()]);
  return NextResponse.json({ ok: true, focus, commitments, customers: mapping.customers, coverage: mapping.totals });
}
