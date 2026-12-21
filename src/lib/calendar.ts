// Google Calendar / iCal sync: parse .ics feeds and description patterns like
//   "us-east-1 Netflix FIFA Final 800k"
// into planned events with an expected traffic peak, then store them in
// google_calendar_events for the capacity-planning + event correlation flow.

import { chInsertRows, chSelect, clickhouse } from "@/lib/clickhouse";
import { parseCustomerName } from "@/lib/name-parser";
import { listCustomerRecords, matchCustomerFromText } from "@/lib/customer-assets";
import { ensureSchema } from "@/lib/schema";
import { invalidateEventAnalysisCache } from "@/lib/event-calendar";
import { REGION_NAMES } from "@/lib/region-constants";

const KNOWN_REGIONS = new Set(Object.keys(REGION_NAMES).map((r) => r.toLowerCase()));

export interface PlannedEvent {
  id: string;
  calendarId: string;
  summary: string;
  description: string;
  location: string;
  startsAt: string;
  endsAt: string;
  region: string;
  customer: string;
  expectedTraffic: number;
  expectedImpact: number;
  preBufferHours: number;
  postBufferHours: number;
  /** Manual override: $/day. When set, skips the 14-day auto baseline. Null/undefined = use auto. */
  manualBaselineDailyUsd?: number | null;
  source: "calendar" | "ics" | "manual";
  status: "upcoming" | "active" | "past";
}

interface CalendarRow {
  id: string;
  calendar_id: string;
  summary: string;
  description: string;
  location: string;
  starts_at: string;
  ends_at: string;
  region: string;
  customer: string;
  expected_traffic: string | number;
  expected_impact: string | number;
  pre_buffer_hours: string | number;
  post_buffer_hours: string | number;
  manual_baseline_daily_usd?: string | number | null;
  raw_ics: string | null;
}

// Shared busy/private placeholder filter for Google Calendar and ICS imports.
// Shared calendars often expose other people's private time as an event titled
// "Busy"; those are not scheduled live events and must never be costed.
export function isBusyCalendarEvent(event: {
  summary?: string | null;
  status?: string | null;
  transparency?: string | null;
  eventType?: string | null;
}): boolean {
  const summary = String(event.summary || "").trim().toLowerCase();
  if (!summary || summary === "busy") return true;
  if (String(event.status || "").toLowerCase() === "cancelled") return true;
  if (String(event.transparency || "").toLowerCase() === "transparent") return true;
  const type = String(event.eventType || "").toLowerCase();
  if (type === "workinglocation" || type === "outofoffice" || type === "focustime") return true;
  return false;
}

export function parseDescription(description: string): { region?: string; customer?: string; expectedTraffic?: number } {
  const parts = (description || "").trim().split(/\s+/);
  // Match against known cloud region codes rather than a loose "ends in a
  // digit" regex — the old pattern matched things like round numbers,
  // years, and scores in event titles ("Round11", "2026", "150") just as
  // readily as a real region like "us-east-1".
  const region = parts.find((p) => KNOWN_REGIONS.has(p.toLowerCase()));
  const trafficMatch = (description || "").match(/(\d+(?:\.\d+)?)\s*k/i);
  const expectedTraffic = trafficMatch ? Math.round(Number(trafficMatch[1]) * 1000) : undefined;
  const remaining = parts.filter((p) => p !== region);
  const customerRaw = remaining.find((p) => parseCustomerName(p) && p.length > 2);
  const customer = customerRaw ? parseCustomerName(customerRaw) : undefined;
  return { region, customer, expectedTraffic };
}

// Parse an iCal date string ("20260810T200000Z") into an ISO string.
function parseIcsDate(raw: string): string {
  const m = String(raw || "").match(/(\d{4})(\d{2})(\d{2})[T\s]?(\d{2})?(\d{2})?(\d{2})?/);
  if (!m) return "";
  const [, y, mo, d, h = "00", mi = "00", s = "00"] = m;
  const iso = `${y}-${mo}-${d}T${h}:${mi}:${s}Z`;
  const dt = new Date(iso);
  return isNaN(dt.getTime()) ? "" : iso;
}

// Parse raw iCalendar (.ics) text into planned events.
export function parseIcs(raw: string): Array<Omit<PlannedEvent, "status">> {
  const events: Array<Omit<PlannedEvent, "status">> = [];
  const blocks = raw.split(/BEGIN:VEVENT/g).slice(1);
  const now = Date.now();
  for (const block of blocks) {
    const field = (name: string) => {
      const line = block.split("\n").find((l) => l.startsWith(name + ":")) || "";
      return line.slice(name.length + 1).trim();
    };
    const summary = field("SUMMARY");
    const description = field("DESCRIPTION");
    const location = field("LOCATION");
    const dtstart = parseIcsDate(field("DTSTART"));
    const dtend = parseIcsDate(field("DTEND"));
    const status = field("STATUS");
    const transp = field("TRANSP");
    if (!summary || !dtstart) continue;
    if (isBusyCalendarEvent({ summary, status: status === "CANCELLED" ? "cancelled" : status, transparency: transp === "TRANSPARENT" ? "transparent" : transp })) continue;
    // Stable UID fallback: hash from content so re-imports don't create duplicates
    const uid = field("UID") || `${summary}|${dtstart}|${dtend}`;

    const parsed = parseDescription(description + " " + summary);
    const parsedTraffic = parsed.expectedTraffic;
    const startsAt = new Date(dtstart).toISOString();
    const endsAt = new Date(dtend || Date.now() + 3600000).toISOString();
    events.push({
      id: "cal_" + hash(uid).toString(36).slice(0, 12),
      calendarId: "ics",
      summary,
      description: description || "",
      location: location || "",
      startsAt,
      endsAt,
      region: parsed.region || (summary.match(/[a-z]{2}-[a-z]+-[0-9]{1}/)?.[0] as string) || "",
      customer: parsed.customer || "Unmapped",
      expectedTraffic: parsedTraffic || 0,
      expectedImpact: 0,
      preBufferHours: 2,
      postBufferHours: 1,
      source: "ics",
    });
    void now;
  }
  return events;
}

export async function listPlannedEvents(): Promise<PlannedEvent[]> {
  await ensureSchema();
  try {
    const rows = await chSelect<CalendarRow>(
      `SELECT id, calendar_id, summary, description, location, starts_at, ends_at,
              region, customer, expected_traffic, expected_impact,
              coalesce(pre_buffer_hours, 2) AS pre_buffer_hours,
              coalesce(post_buffer_hours, 1) AS post_buffer_hours,
              manual_baseline_daily_usd, raw_ics
       FROM eventscale.google_calendar_events FINAL
       WHERE starts_at >= now() - INTERVAL 180 DAY
       ORDER BY starts_at DESC
       LIMIT 2000`
    );
    return rows.map(mapRow);
  } catch (err) {
    console.error("[calendar] list failed:", err);
    return [];
  }
}

export async function resolveCalendarCustomer(text: string): Promise<string> {
  const customers = await listCustomerRecords();
  const mapped = matchCustomerFromText(text, customers);
  if (mapped) return mapped.customer.name;
  const parsed = parseDescription(text);
  return parsed.customer || "Unmapped";
}

// Free-text event descriptions rarely spell out an AWS region code (they say
// "India Region", not "ap-south-1"), so when parseDescription finds nothing,
// fall back to where the customer's infra actually lives instead of a
// hardcoded region.
async function customerHomeRegion(customerName: string): Promise<string | undefined> {
  if (!customerName || customerName === "Unmapped") return undefined;
  const rows = await chSelect<{ region: string }>(
    `SELECT a.region AS region
     FROM eventscale.customers c FINAL
     JOIN eventscale.customer_asset_links l FINAL ON c.id = l.customer_id AND l.unlinked = 0
     JOIN eventscale.infra_assets a FINAL ON l.asset_id = a.id
     WHERE lower(c.name) = '${esc(customerName.toLowerCase())}' AND a.region != ''
     GROUP BY a.region ORDER BY count() DESC LIMIT 1`
  );
  return rows[0]?.region;
}

function toChDt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 19).replace("T", " ");
  return d.toISOString().slice(0, 19).replace("T", " ");
}

export async function persistPlannedEvents(events: Array<Omit<PlannedEvent, "status">>): Promise<number> {
  await ensureSchema();
  if (!events.length) return 0;
  const existing = await chSelect<{ id: string; pre_buffer_hours: string | number; post_buffer_hours: string | number }>(
    `SELECT id, coalesce(pre_buffer_hours, 2) AS pre_buffer_hours, coalesce(post_buffer_hours, 1) AS post_buffer_hours
     FROM eventscale.google_calendar_events FINAL`
  );
  const buffers = new Map(existing.map((r) => [r.id, r]));
  const now = toChDt(new Date().toISOString());
  await chInsertRows(
    "eventscale.google_calendar_events",
    events.map((e) => {
      const prev = buffers.get(e.id);
      return {
        id: e.id,
        calendar_id: e.calendarId,
        summary: e.summary,
        description: e.description,
        location: e.location,
        starts_at: toChDt(e.startsAt),
        ends_at: toChDt(e.endsAt),
        region: e.region,
        customer: e.customer,
        expected_traffic: e.expectedTraffic,
        expected_impact: e.expectedImpact,
        pre_buffer_hours: prev ? Number(prev.pre_buffer_hours) || e.preBufferHours : e.preBufferHours,
        post_buffer_hours: prev ? Number(prev.post_buffer_hours) || e.postBufferHours : e.postBufferHours,
        raw_ics: e.source === "ics" ? "ics" : "gcal",
        imported_at: now,
      };
    })
  );
  try {
    invalidateEventAnalysisCache();
  } catch {}
  return events.length;
}

// Delete every synced/imported planned calendar event. Used when switching
// Google credentials/calendars or removing legacy Busy/duplicate imports
// before a clean re-sync.
export async function clearPlannedEvents(): Promise<number> {
  await ensureSchema();
  const rows = await chSelect<{ c: string }>(
    "SELECT count() AS c FROM eventscale.google_calendar_events FINAL"
  );
  const deleted = Number(rows[0]?.c) || 0;
  await clickhouse.command({ query: "TRUNCATE TABLE eventscale.google_calendar_events" });
  try {
    invalidateEventAnalysisCache();
  } catch {}
  return deleted;
}

export async function importIcs(raw: string): Promise<number> {
  const parsed = parseIcs(raw);
  if (parsed.length === 0) return 0;
  const mapped = await Promise.all(
    parsed.map(async (e) => {
      const customer = await resolveCalendarCustomer(`${e.summary} ${e.description} ${e.location}`);
      const region = e.region || (await customerHomeRegion(customer)) || "us-east-1";
      return { ...e, customer, region };
    })
  );
  return persistPlannedEvents(mapped);
}

export function isGoogleCalendarServiceAccountConfigured(): boolean {
  return !!(
    process.env.GOOGLE_CALENDAR_CLIENT_EMAIL &&
    process.env.GOOGLE_CALENDAR_PRIVATE_KEY &&
    process.env.GOOGLE_CALENDAR_ID
  );
}

export function isGoogleOAuthAppConfigured(): boolean {
  return !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

export function isGoogleCalendarConfigured(): boolean {
  return isGoogleOAuthAppConfigured() || isGoogleCalendarServiceAccountConfigured();
}

export function googleEventId(googleId: string): string {
  return "cal_" + hash(googleId).toString(36).slice(0, 12);
}

// Prefer OAuth (calendar-oauth). Service-account env vars remain a fallback.
export async function syncGoogleCalendar(): Promise<{ ok: boolean; imported: number; detail: string }> {
  const { getCalendarOauthStatus, syncScheduledLiveEvents } = await import("@/lib/calendar-oauth");
  const oauth = await getCalendarOauthStatus();
  if (oauth.connected) return syncScheduledLiveEvents();

  if (!isGoogleCalendarServiceAccountConfigured()) {
    return {
      ok: false,
      imported: 0,
      detail: "Connect Google Calendar with OAuth (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET), then subscribe to the calendar named “Scheduled Live Events”.",
    };
  }
  try {
    const { google } = await import("googleapis");
    const auth = new google.auth.JWT({
      email: process.env.GOOGLE_CALENDAR_CLIENT_EMAIL,
      key: (process.env.GOOGLE_CALENDAR_PRIVATE_KEY || "").replace(/\\n/g, "\n"),
      scopes: ["https://www.googleapis.com/auth/calendar.readonly"],
    });
    const cal = google.calendar({ version: "v3", auth });
    const timeMin = new Date(Date.now() - 7 * 86400000).toISOString();
    const timeMax = new Date(Date.now() + 90 * 86400000).toISOString();
    const res = await cal.events.list({
      calendarId: process.env.GOOGLE_CALENDAR_ID!,
      timeMin,
      timeMax,
      singleEvents: true,
      orderBy: "startTime",
      maxResults: 100,
    });

    const items = res.data.items || [];
    if (!items.length) return { ok: true, imported: 0, detail: "No upcoming events found in the calendar window." };

    const imported = await persistGoogleApiEvents(items, process.env.GOOGLE_CALENDAR_ID || "primary");
    return { ok: true, imported, detail: `Synced ${imported} event(s) from Google Calendar.` };
  } catch (err) {
    console.error("[calendar] google sync failed:", err);
    return { ok: false, imported: 0, detail: "Google Calendar sync failed: " + (err instanceof Error ? err.message : String(err)) };
  }
}

export async function persistGoogleApiEvents(
  items: Array<{
    id?: string | null;
    summary?: string | null;
    description?: string | null;
    location?: string | null;
    status?: string | null;
    transparency?: string | null;
    eventType?: string | null;
    start?: { dateTime?: string | null; date?: string | null } | null;
    end?: { dateTime?: string | null; date?: string | null } | null;
  }>,
  calendarId: string
): Promise<number> {
  const planned: Array<Omit<PlannedEvent, "status">> = [];
  for (const it of items) {
    const start = it.start?.dateTime || it.start?.date || "";
    const end = it.end?.dateTime || it.end?.date || "";
    if (!start) continue;
    if (isBusyCalendarEvent(it)) continue;
    const uid = it.id || start + (it.summary || "");
    const summary = String(it.summary || "").trim();
    const description = it.description || "";
    const location = it.location || "";
    const parsed = parseDescription(`${description} ${summary} ${location}`);
    const customer = await resolveCalendarCustomer(`${summary} ${description} ${location}`);
    const region = parsed.region || (await customerHomeRegion(customer)) || "us-east-1";
    const startsAt = new Date(start).toISOString();
    const endsAt = new Date(end || start).toISOString();
    const hours = Math.max(1, (new Date(endsAt).getTime() - new Date(startsAt).getTime()) / 3600000);
    planned.push({
      id: googleEventId(uid),
      calendarId,
      summary,
      description,
      location,
      startsAt,
      endsAt,
      region,
      customer,
      expectedTraffic: parsed.expectedTraffic || 0,
      expectedImpact: Math.round(hours * 50),
      preBufferHours: 2,
      postBufferHours: 1,
      source: "calendar",
    });
  }
  return persistPlannedEvents(planned);
}

function mapRow(r: CalendarRow): PlannedEvent {
  const startsAt = new Date(r.starts_at).getTime();
  const endsAt = new Date(r.ends_at).getTime();
  const nowMs = Date.now();
  const status: PlannedEvent["status"] = startsAt <= nowMs && endsAt > nowMs ? "active" : startsAt > nowMs ? "upcoming" : "past";
  return {
    id: r.id,
    calendarId: r.calendar_id,
    summary: r.summary,
    description: r.description,
    location: r.location || "",
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    region: r.region || "us-east-1",
    customer: r.customer || "Unmapped",
    expectedTraffic: Number(r.expected_traffic) || 0,
    expectedImpact: Number(r.expected_impact) || 0,
    preBufferHours: Number(r.pre_buffer_hours ?? 2) || 0,
    postBufferHours: Number(r.post_buffer_hours ?? 1) || 0,
    manualBaselineDailyUsd: r.manual_baseline_daily_usd != null ? Number(r.manual_baseline_daily_usd) : null,
    source: r.raw_ics ? "ics" : "calendar",
    status,
  };
}

// Update one event's analysis window (pre/post buffer hours, individually).
export async function updateEventBuffers(id: string, preBufferHours: number, postBufferHours: number): Promise<void> {
  await clickhouse.command({
    query: `INSERT INTO eventscale.google_calendar_events
      (id, calendar_id, summary, description, location, starts_at, ends_at, region, customer,
       expected_traffic, expected_impact, pre_buffer_hours, post_buffer_hours, raw_ics, imported_at)
      SELECT id, calendar_id, summary, description, location, starts_at, ends_at, region, customer,
             expected_traffic, expected_impact, {pre:Float64}, {post:Float64}, raw_ics, now()
      FROM eventscale.google_calendar_events FINAL WHERE id = {id:String}`,
    query_params: { id, pre: preBufferHours, post: postBufferHours },
  });
}

// Set or clear the manual baseline cost for one event ($/day, or null to revert to auto).
export async function updateEventManualBaseline(id: string, dailyUsd: number | null): Promise<void> {
  await clickhouse.command({
    query: dailyUsd === null
      ? `INSERT INTO eventscale.google_calendar_events
          (id, calendar_id, summary, description, location, starts_at, ends_at, region, customer,
           expected_traffic, expected_impact, pre_buffer_hours, post_buffer_hours, manual_baseline_daily_usd, raw_ics, imported_at)
          SELECT id, calendar_id, summary, description, location, starts_at, ends_at, region, customer,
                 expected_traffic, expected_impact, pre_buffer_hours, post_buffer_hours, NULL, raw_ics, now()
          FROM eventscale.google_calendar_events FINAL WHERE id = {id:String}`
      : `INSERT INTO eventscale.google_calendar_events
          (id, calendar_id, summary, description, location, starts_at, ends_at, region, customer,
           expected_traffic, expected_impact, pre_buffer_hours, post_buffer_hours, manual_baseline_daily_usd, raw_ics, imported_at)
          SELECT id, calendar_id, summary, description, location, starts_at, ends_at, region, customer,
                 expected_traffic, expected_impact, pre_buffer_hours, post_buffer_hours, {daily:Float64}, raw_ics, now()
          FROM eventscale.google_calendar_events FINAL WHERE id = {id:String}`,
    query_params: dailyUsd === null ? { id } : { id, daily: dailyUsd },
  });
}

function esc(s: string): string {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\u0000/g, "");
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
