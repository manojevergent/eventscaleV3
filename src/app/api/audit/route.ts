import { NextRequest, NextResponse } from "next/server";
import { requireRole, listAuditLog } from "@/lib/guard";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "audit.view");
  if (guard.denied) return guard.denied;
  const limit = Number(request.nextUrl.searchParams.get("limit") || 100);
  const rows = await listAuditLog(limit);
  return NextResponse.json({ entries: rows });
}
