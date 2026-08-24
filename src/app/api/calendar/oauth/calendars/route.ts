import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { getCalendarOauthStatus, listVisibleCalendars, setCalendarSelection, syncScheduledLiveEvents } from "@/lib/calendar-oauth";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "calendar.events.view");
  if (guard.denied) return guard.denied;
  try {
    const oauth = await getCalendarOauthStatus();
    if (!oauth.connected) {
      return NextResponse.json({ ok: false, error: "Google Calendar is not connected." }, { status: 400 });
    }
    const calendars = await listVisibleCalendars();
    return NextResponse.json({
      ok: true,
      calendars,
      selectedId: oauth.calendarId,
      selectedName: oauth.calendarName,
    });
  } catch (err) {
    console.error("[calendar/oauth/calendars] failed:", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "calendar.events.view");
  if (guard.denied) return guard.denied;
  try {
    const body = await request.json().catch(() => ({}));
    if (body.calendarId) {
      await setCalendarSelection(String(body.calendarId), String(body.name || ""));
    }
    const result = await syncScheduledLiveEvents();
    return NextResponse.json({
      ok: result.ok,
      imported: result.imported,
      detail: result.detail,
      calendarName: result.calendarName || String(body.name || ""),
    });
  } catch (err) {
    console.error("[calendar/oauth/calendars] select failed:", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}