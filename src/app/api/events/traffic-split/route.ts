import { NextRequest, NextResponse } from "next/server";
import { chSelect } from "@/lib/clickhouse";
import { requireRole } from "@/lib/guard";
import { getTrafficSplit } from "@/lib/traffic-split";

function parseTimeMs(raw: string | null): number {
  const s = String(raw || "").trim();
  if (!s) return NaN;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) {
    return new Date(s.replace(" ", "T") + "Z").getTime();
  }
  return new Date(s).getTime();
}

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "events.view");
  if (guard.denied) return guard.denied;

  const sp = request.nextUrl.searchParams;
  const startParam = sp.get("start");
  const endParam = sp.get("end");
  const eventId = sp.get("eventId");
  let customer = (sp.get("customer") || "").trim();

  let startMs = NaN;
  let endMs = NaN;

  if (startParam && endParam) {
    startMs = parseTimeMs(startParam);
    endMs = parseTimeMs(endParam);
  } else if (eventId) {
    try {
      const rows = await chSelect<{ starts_at: string; ends_at: string; customer: string }>(
        `SELECT e.starts_at, e.ends_at,
                coalesce(nullIf(o.customer_name, ''), e.customer) AS customer
         FROM eventscale.google_calendar_events AS e FINAL
         LEFT JOIN (
           SELECT event_id, argMax(customer_name, updated_at) AS customer_name
           FROM eventscale.calendar_event_customers
           GROUP BY event_id
         ) AS o ON e.id = o.event_id
         WHERE e.id = {id:String}
         LIMIT 1`,
        { id: eventId }
      );
      if (!rows.length) {
        return NextResponse.json({ ok: false, error: "Event not found" }, { status: 404 });
      }
      const preHours = Math.max(0, Number(sp.get("preBufferHours")) || 0);
      const postHours = Math.max(0, Number(sp.get("postBufferHours")) || 0);
      startMs = parseTimeMs(rows[0].starts_at) - preHours * 3600000;
      endMs = parseTimeMs(rows[0].ends_at) + postHours * 3600000;
      if (!customer) customer = String(rows[0].customer || "").trim();
    } catch (err) {
      console.error("[api/events/traffic-split] event lookup failed:", err);
      return NextResponse.json(
        { ok: false, error: err instanceof Error ? err.message : "Event lookup failed" },
        { status: 500 }
      );
    }
  } else {
    return NextResponse.json(
      { ok: false, error: "Provide start and end timestamps, or an eventId" },
      { status: 400 }
    );
  }

  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return NextResponse.json({ ok: false, error: "Invalid event window" }, { status: 400 });
  }

  if (customer === "__IGNORE__" || customer.toLowerCase() === "unassigned" || customer.toLowerCase() === "unmapped") {
    customer = "";
  }

  try {
    const split = await getTrafficSplit(startMs, endMs, customer || undefined);
    return NextResponse.json({ ok: true, split });
  } catch (err) {
    console.error("[api/events/traffic-split] failed:", err);
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Failed to load API traffic split" },
      { status: 500 }
    );
  }
}
