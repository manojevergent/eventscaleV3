import { NextRequest, NextResponse } from "next/server";
import { correlateEvents, correlationSummary, correlationHistory } from "@/lib/correlation";
import { requireRole } from "@/lib/guard";
import { cachedJson } from "@/lib/http-cache";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "events.correlation.view");
  if (guard.denied) return guard.denied;
  try {
    const rows = await correlateEvents();
    const summary = correlationSummary(rows);
    const history = await correlationHistory();
    return cachedJson({ summary, events: rows, history }, 30);
  } catch (err) {
    console.error("[events/correlation] failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
