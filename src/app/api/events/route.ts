import { NextRequest, NextResponse } from "next/server";
import { listEvents } from "@/lib/events";
import { requireRole } from "@/lib/guard";
import { getLiveTrafficSummary, getTrafficSummariesForWindows } from "@/lib/traffic-split";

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
      customer: e.customer,
    }))
    .filter(
      (w) =>
        Number.isFinite(w.startMs) &&
        Number.isFinite(w.endMs) &&
        w.endMs > w.startMs &&
        w.startMs < now
    );

  const summaries = windows.length ? await getTrafficSummariesForWindows(windows) : {};

  // Ledger rows can lag behind New Relic by hours (or only cover some
  // customers). For active events and events that closed in the last day,
  // fill any missing card summaries from live New Relic in small batches.
  const liveTargets = windows
    .filter(
      (w) =>
        !summaries[w.id]?.hasData &&
        w.startMs < now &&
        w.endMs > now - 24 * 3600000
    )
    .slice(0, 12);
  for (let i = 0; i < liveTargets.length; i += 4) {
    const batch = liveTargets.slice(i, i + 4);
    await Promise.all(
      batch.map(async (w) => {
        const live = await getLiveTrafficSummary(w.startMs, w.endMs, w.customer);
        if (live) summaries[w.id] = live;
      })
    );
  }

  return NextResponse.json({
    events: events.map((e) => ({ ...e, traffic: summaries[e.id] ?? null })),
  });
}
