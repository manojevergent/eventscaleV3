import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import {
  listPlannedEvents,
  importIcs,
  syncGoogleCalendar,
  isGoogleCalendarConfigured,
  updateEventBuffers,
} from "@/lib/calendar";
import { parseCustomerName, nameParserExamples } from "@/lib/name-parser";
import { disconnectCalendarOauth, getCalendarOauthStatus } from "@/lib/calendar-oauth";
import { analyzePlannedEvents } from "@/lib/event-calendar";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "calendar.events.view");
  if (guard.denied) return guard.denied;

  try {
    const withCost = request.nextUrl.searchParams.get("withCost") === "1";
    const events = await listPlannedEvents();
    const upcoming = events.filter((e) => e.status === "upcoming");
    const active = events.filter((e) => e.status === "active");
    const costs = withCost ? await analyzePlannedEvents(events) : {};
    const oauth = await getCalendarOauthStatus();
    return NextResponse.json({
      events: events.map((e) => {
        const cost = costs[e.id];
        return cost
          ? {
              ...e,
              windowCostUsd: cost.totalCostUsd,
              mapped: cost.mapped,
              windowStart: cost.windowStart,
              windowEnd: cost.windowEnd,
            }
          : e;
      }),
      costs,
      summary: {
        total: events.length,
        upcoming: upcoming.length,
        active: active.length,
        peakTraffic: events.reduce((a, e) => a + e.expectedTraffic, 0),
        expectedImpact: Math.round(events.reduce((a, e) => a + e.expectedImpact, 0)),
        mappedCostUsd: Object.values(costs).reduce((a, c) => a + (c.mapped ? c.totalCostUsd : 0), 0),
      },
      parser: {
        examples: nameParserExamples(),
      },
      googleConfigured: isGoogleCalendarConfigured() || oauth.connected,
      oauth,
    });
  } catch (err) {
    console.error("[calendar] failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "calendar.events.sync");
  if (guard.denied) return guard.denied;

  try {
    const body = await request.json();

    if (body.mode === "disconnect") {
      await disconnectCalendarOauth();
      return NextResponse.json({ ok: true, detail: "Google Calendar disconnected." });
    }

    if (body.mode === "google") {
      const result = await syncGoogleCalendar();
      return NextResponse.json(
        { imported: result.imported, detail: result.detail, ok: result.ok },
        { status: result.ok ? 200 : 400 }
      );
    }

    const raw = String(body.raw || "");
    const count = await importIcs(raw);
    if (count === 0) {
      return NextResponse.json({ error: "No VEVENT blocks parsed from the .ics payload." }, { status: 400 });
    }
    return NextResponse.json({ imported: count, ok: true });
  } catch (err) {
    console.error("[calendar] import failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const guard = await requireRole(request, "calendar.events.update");
  if (guard.denied) return guard.denied;

  try {
    const body = await request.json();
    if (body.eventId) {
      const eventId = String(body.eventId);
      const pre = Number(body.preBufferHours);
      const post = Number(body.postBufferHours);
      if (!Number.isFinite(pre) || !Number.isFinite(post) || pre < 0 || post < 0 || pre > 48 || post > 48) {
        return NextResponse.json({ error: "preBufferHours / postBufferHours must be 0–48" }, { status: 400 });
      }
      await updateEventBuffers(eventId, pre, post);
      return NextResponse.json({ ok: true, eventId, preBufferHours: pre, postBufferHours: post });
    }
    return NextResponse.json({ name: parseCustomerName(String(body.name || "")) });
  } catch (err) {
    console.error("[calendar] buffer update failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
