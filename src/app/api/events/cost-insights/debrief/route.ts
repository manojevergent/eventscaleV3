import { NextRequest, NextResponse } from "next/server";
import { eventDebrief } from "@/lib/event-cost";
import { requireRole } from "@/lib/guard";

// GET ?eventId=... — postmortem narrative for a single detected event.
export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "events.cost-insights.view");
  if (guard.denied) return guard.denied;
  const eventId = request.nextUrl.searchParams.get("eventId");
  if (!eventId) return NextResponse.json({ error: "eventId is required" }, { status: 400 });
  try {
    const debrief = await eventDebrief(eventId);
    if (!debrief) return NextResponse.json({ error: "Event not found" }, { status: 404 });
    return NextResponse.json(debrief);
  } catch (err) {
    console.error("[events/cost-insights] debrief failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
