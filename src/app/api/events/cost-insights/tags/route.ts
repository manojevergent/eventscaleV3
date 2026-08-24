import { NextRequest, NextResponse } from "next/server";
import { eventTags, addEventTags, removeEventTag } from "@/lib/event-cost";
import { requireRole, auditLog } from "@/lib/guard";

// GET ?eventId=... — tags on an event (or all tags when omitted).
// POST {eventId, tags} — attach tags, recomputes tag-based allocations.
// DELETE ?eventId=...&key=... — detach a single tag.
export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "events.cost-insights.view");
  if (guard.denied) return guard.denied;
  try {
    const eventId = request.nextUrl.searchParams.get("eventId") || undefined;
    return NextResponse.json({ tags: await eventTags(eventId) });
  } catch (err) {
    console.error("[events/cost-insights] tags failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "events.cost-insights.tag");
  if (guard.denied) return guard.denied;
  try {
    const body = (await request.json()) as { eventId?: string; tags?: Record<string, string> };
    if (!body.eventId || !body.tags || typeof body.tags !== "object") {
      return NextResponse.json({ error: "eventId and tags are required" }, { status: 400 });
    }
    const tags = await addEventTags(body.eventId, body.tags);
    await auditLog({
      actor: guard.role || "finance",
      role: guard.role || "finance",
      action: "events.cost-insights.tag",
      resource: "/api/events/cost-insights/tags",
      detail: `Tagged event ${body.eventId} with ${Object.keys(body.tags).length} key(s)`,
    });
    return NextResponse.json({ ok: true, tags });
  } catch (err) {
    console.error("[events/cost-insights] tag failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const guard = await requireRole(request, "events.cost-insights.tag");
  if (guard.denied) return guard.denied;
  const eventId = request.nextUrl.searchParams.get("eventId");
  const key = request.nextUrl.searchParams.get("key");
  if (!eventId || !key) return NextResponse.json({ error: "eventId and key are required" }, { status: 400 });
  try {
    await removeEventTag(eventId, key);
    await auditLog({
      actor: guard.role || "finance",
      role: guard.role || "finance",
      action: "events.cost-insights.tag",
      resource: "/api/events/cost-insights/tags",
      detail: `Removed tag ${key} from event ${eventId}`,
    });
    return NextResponse.json({ ok: true, tags: await eventTags(eventId) });
  } catch (err) {
    console.error("[events/cost-insights] tag delete failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
