import { NextRequest, NextResponse } from "next/server";
import { listEvents } from "@/lib/events";
import { requireRole } from "@/lib/guard";
import { getTrafficSummariesForWindows } from "@/lib/traffic-split";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "events.view");
  if (guard.denied) return guard.denied;

  const events = await listEvents();
  const now = Date.now();
  const windows = events
    .filter((e) => e.windowStart && e.windowEnd)
    .map((e) => ({
      id: e.id,
      startMs: new Date(e.windowStart as string).getTime(),
      endMs: new Date(e.windowEnd as string).getTime(),
    }))
    .filter(
      (w) =>
        Number.isFinite(w.startMs) &&
        Number.isFinite(w.endMs) &&
        w.endMs > w.startMs &&
        w.startMs < now
    );

  const summaries = windows.length ? await getTrafficSummariesForWindows(windows) : {};
  return NextResponse.json({
    events: events.map((e) => ({ ...e, traffic: summaries[e.id] ?? null })),
  });
}
