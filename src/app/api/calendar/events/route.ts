import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import {
  listPlannedEvents,
  importIcs,
  syncGoogleCalendar,
  isGoogleCalendarConfigured,
  updateEventBuffers,
  setEventManualBaseline,
  setEventDedupeOf,
  assignEventCustomers,
  rematchAllEvents,
  clearPlannedEvents,
} from "@/lib/calendar";
import { parseCustomerName, nameParserExamples } from "@/lib/name-parser";
import { disconnectCalendarOauth, getCalendarOauthStatus } from "@/lib/calendar-oauth";
import { analyzePlannedEvents, invalidateEventAnalysisCache } from "@/lib/event-calendar";
import { auditLog } from "@/lib/guard";
import { computeEventWarnings, getCalendarSyncStatus, resolveDuplicateIgnoreIds } from "@/lib/planned-intelligence";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "calendar.events.view");
  if (guard.denied) return guard.denied;

  try {
    const sp = request.nextUrl.searchParams;
    const withCost = sp.get("withCost") === "1";
    const fromRaw = sp.get("from");
    const toRaw = sp.get("to");
    const fromIso = fromRaw && !Number.isNaN(new Date(fromRaw).getTime()) ? new Date(fromRaw).toISOString() : undefined;
    const toIso = toRaw && !Number.isNaN(new Date(toRaw).getTime()) ? new Date(toRaw).toISOString() : undefined;
    const events = await listPlannedEvents({ fromIso, toIso });
    const upcoming = events.filter((e) => e.status === "upcoming");
    const active = events.filter((e) => e.status === "active");
    // ponytail: cap cost analysis — analyzing thousands of events per page load times out
    const COST_CAP = 50;
    const costs = withCost && events.length <= COST_CAP ? await analyzePlannedEvents(events) : {};
    const [oauth, status] = await Promise.all([getCalendarOauthStatus(), getCalendarSyncStatus()]);
    const warnings = computeEventWarnings(events);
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
      status,
      warnings,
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

    if (body.mode === "clear") {
      const deleted = await clearPlannedEvents();
      await auditLog({
        actor: guard.name || guard.role,
        role: guard.role,
        action: "calendar.events.clear",
        resource: "/api/calendar/events",
        detail: `cleared ${deleted} calendar event(s)`,
        ip: request.headers.get("x-forwarded-for") || "",
      });
      return NextResponse.json({
        ok: true,
        deleted,
        detail: `Removed ${deleted} calendar event(s). Re-sync from Google Calendar to refresh.`,
      });
    }

    if (body.mode === "google") {
      const result = await syncGoogleCalendar();
      return NextResponse.json(
        { imported: result.imported, detail: result.detail, ok: result.ok },
        { status: result.ok ? 200 : 400 }
      );
    }

    if (body.op === "assign") {
      const { eventIds, customerId, customerName } = body as { eventIds: unknown; customerId: unknown; customerName: unknown };
      const ids = Array.isArray(eventIds) ? (eventIds as unknown[]).filter((id): id is string => typeof id === "string") : [];
      const isIgnore = customerName === "__IGNORE__" || customerId === "__IGNORE__";
      if (!ids.length || (!customerId && !isIgnore)) {
        return NextResponse.json({ ok: false, error: "eventIds and customerId required" }, { status: 400 });
      }
      await assignEventCustomers(
        ids,
        isIgnore ? "__IGNORE__" : String(customerId),
        isIgnore ? "__IGNORE__" : String(customerName || ""),
        "manual"
      );
      invalidateEventAnalysisCache();
      await auditLog({
        actor: guard.name || guard.role,
        role: guard.role,
        action: "calendar.events.assign",
        resource: "/api/calendar/events",
        detail: `${ids.length} events → ${isIgnore ? "__IGNORE__" : String(customerName || customerId)}`,
        ip: request.headers.get("x-forwarded-for") || "",
      });
      return NextResponse.json({ ok: true });
    }

    if (body.op === "rematch") {
      const result = await rematchAllEvents();
      return NextResponse.json({ ok: true, ...result });
    }

    if (body.op === "batch-costs") {
      const ids = Array.isArray(body.eventIds) ? (body.eventIds as string[]).filter((id): id is string => typeof id === "string") : [];
      if (!ids.length) return NextResponse.json({ ok: true, costs: {} });
      const target = (await listPlannedEvents({ ids, limit: Math.min(ids.length, 5000) })).slice(0, 500);
      const costs = await analyzePlannedEvents(target);
      return NextResponse.json({ ok: true, costs });
    }

    if (body.op === "resolve-duplicates") {
      const keepIds = Array.isArray(body.keepIds) ? (body.keepIds as unknown[]).filter((id): id is string => typeof id === "string") : [];
      const explicitIgnoreIds = Array.isArray(body.ignoreIds) ? (body.ignoreIds as unknown[]).filter((id): id is string => typeof id === "string") : [];
      const allEvents = await listPlannedEvents({
        fromIso: "2020-01-01T00:00:00.000Z",
        toIso: "2100-01-01T00:00:00.000Z",
        limit: 20000,
      });
      const { ignoreIds, groups } = resolveDuplicateIgnoreIds(allEvents, keepIds, explicitIgnoreIds);
      for (let i = 0; i < ignoreIds.length; i += 500) {
        await assignEventCustomers(ignoreIds.slice(i, i + 500), "__IGNORE__", "__IGNORE__", "manual");
      }
      if (keepIds.length) await setEventDedupeOf(keepIds, null);
      await auditLog({
        actor: guard.name || guard.role,
        role: guard.role,
        action: "calendar.events.resolve_duplicates",
        resource: "/api/calendar/events",
        detail: `ignored ${ignoreIds.length} duplicate(s) across ${groups} group(s)`,
        ip: request.headers.get("x-forwarded-for") || "",
      });
      return NextResponse.json({ ok: true, ignored: ignoreIds.length, groups, ignoredIds: ignoreIds });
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
    if (body.eventId && body.manualBaselineDailyUsd !== undefined) {
      const eventId = String(body.eventId);
      const raw = body.manualBaselineDailyUsd;
      const dailyUsd = raw === null || raw === "" ? null : Number(raw);
      if (dailyUsd != null && (!Number.isFinite(dailyUsd) || dailyUsd < 0)) {
        return NextResponse.json({ error: "manualBaselineDailyUsd must be a non-negative number or null" }, { status: 400 });
      }
      await setEventManualBaseline(eventId, dailyUsd);
      invalidateEventAnalysisCache();
      await auditLog({
        actor: guard.role,
        role: guard.role,
        action: "calendar.event.baseline",
        resource: "/api/calendar/events",
        detail: `event=${eventId} baseline=${dailyUsd == null ? "cleared" : dailyUsd}`,
        ip: request.headers.get("x-forwarded-for") || "",
      });
      return NextResponse.json({ ok: true, eventId, manualBaselineDailyUsd: dailyUsd });
    }
    if (body.eventId) {
      const eventId = String(body.eventId);
      const pre = Number(body.preBufferHours);
      const post = Number(body.postBufferHours);
      if (!Number.isFinite(pre) || !Number.isFinite(post) || pre < 0 || post < 0 || pre > 48 || post > 48) {
        return NextResponse.json({ error: "preBufferHours / postBufferHours must be 0–48" }, { status: 400 });
      }
      await updateEventBuffers(eventId, pre, post);
      invalidateEventAnalysisCache();
      await auditLog({
        actor: guard.role,
        role: guard.role,
        action: "calendar.event.buffers",
        resource: "/api/calendar/events",
        detail: `event=${eventId} pre=${pre} post=${post}`,
        ip: request.headers.get("x-forwarded-for") || "",
      });
      return NextResponse.json({ ok: true, eventId, preBufferHours: pre, postBufferHours: post });
    }
    return NextResponse.json({ name: parseCustomerName(String(body.name || "")) });
  } catch (err) {
    console.error("[calendar] buffer update failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
