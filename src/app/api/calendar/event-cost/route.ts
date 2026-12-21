import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { analyzeEventCost } from "@/lib/event-calendar";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "capacity-planner.view");
  if (guard.denied) return guard.denied;

  try {
    const sp = request.nextUrl.searchParams;
    const eventId = sp.get("eventId");
    const preRaw = sp.get("preBuffer");
    const postRaw = sp.get("postBuffer");
    const pre = preRaw != null && preRaw !== "" ? Number(preRaw) : undefined;
    const post = postRaw != null && postRaw !== "" ? Number(postRaw) : undefined;

    if (!eventId) {
      return NextResponse.json({ ok: false, error: "eventId is required" }, { status: 400 });
    }

    const analysis = await analyzeEventCost(eventId, pre, post);
    if (!analysis) {
      return NextResponse.json({ ok: false, error: "Event not found" }, { status: 404 });
    }

    return NextResponse.json({ ok: true, analysis });
  } catch (err) {
    console.error("[api/calendar/event-cost] failed:", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
