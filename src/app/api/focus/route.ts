import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { ingestFocusCsv, focusHasData } from "@/lib/focus";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "focus.view");
  if (guard.denied) return guard.denied;
  return NextResponse.json({ ok: true, hasData: await focusHasData() });
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "focus.ingest");
  if (guard.denied) return guard.denied;
  const text = await request.text();
  if (!text.trim()) return NextResponse.json({ ok: false, error: "CSV body required" }, { status: 400 });
  const result = await ingestFocusCsv(text);
  return NextResponse.json({ ok: true, ...result });
}
