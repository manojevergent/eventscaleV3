// Google Calendar / iCal sync: parse .ics feeds and description patterns like
//   "us-east-1 Netflix FIFA Final 800k"
// into planned events with an expected traffic peak, then store them in
// google_calendar_events for the capacity-planning + event correlation flow.

import { chInsertRows, chSelect, chExec, clickhouse } from "@/lib/clickhouse";
import { parseCustomerName } from "@/lib/name-parser";
import { listCustomerRecords, matchCustomerFromText, type CustomerRecord } from "@/lib/customer-assets";
import { ensureSchema } from "@/lib/schema";
import { exactEventFingerprint, parseEventMs } from "@/lib/event-dedupe";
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
  customerId?: string;
  customerSource?: string;
  expectedTraffic: number;
  expectedImpact: number;
  preBufferHours: number;
  postBufferHours: number;
  manualBaselineDailyUsd?: number | null;
  /** Canonical event ID when sync detected this as an exact duplicate. */
  dedupeOf?: string;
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
  customer_id: string;
  customer_source: string;
  expected_traffic: string | number;
  expected_impact: string | number;
  pre_buffer_hours: string | number;
  post_buffer_hours: string | number;
  manual_baseline_daily_usd?: string | number | null;
  dedupe_of?: string;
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
  // Match known cloud region codes rather than a loose "ends in a digit"
  // pattern which mistook years, round numbers and scores for regions.
  const region = parts.find((p) => KNOWN_REGIONS.has(p.toLowerCase())) || undefined;
  const trafficMatch = (description || "").match(/(\d+(?:\.\d+)?)\s*k/i);
  const expectedTraffic = trafficMatch ? Math.round(Number(trafficMatch[1]) * 1000) : undefined;
  const remaining = parts.filter((p) => p !== region);
  const customerRaw = remaining.find((p) => parseCustomerName(p) && p.length > 2);
  const customer = customerRaw ? parseCustomerName(customerRaw) : undefined;
  return { region, customer, expectedTraffic };
}

async function customerHomeRegion(customerName: string): Promise<string | undefined> {
  if (!customerName || customerName === "Unmapped") return undefined;
  try {
    const rows = await chSelect<{ region: string }>(
      `SELECT a.region AS region
       FROM eventscale.customers c FINAL
       JOIN eventscale.customer_asset_links l FINAL ON c.id = l.customer_id AND l.unlinked = 0
       JOIN eventscale.infra_assets a FINAL ON a.id = l.asset_id
       WHERE lower(c.name) = {customer:String} AND a.region != ''
       GROUP BY a.region ORDER BY count() DESC LIMIT 1`,
      { customer: customerName.toLowerCase() }
    );
    return rows[0]?.region;
  } catch {
    return undefined;
  }
}

let homeRegionsCache: { ts: number; map: Map<string, string> } | null = null;
async function customerHomeRegions(): Promise<Map<string, string>> {
  if (homeRegionsCache && Date.now() - homeRegionsCache.ts < 300_000) return homeRegionsCache.map;
  const map = new Map<string, string>();
  try {
    const rows = await chSelect<{ customer: string; region: string; n: string | number }>(
      `SELECT lower(c.name) AS customer, a.region AS region, count() AS n
       FROM eventscale.customers c FINAL
       JOIN eventscale.customer_asset_links l FINAL ON c.id = l.customer_id AND l.unlinked = 0
       JOIN eventscale.infra_assets a FINAL ON a.id = l.asset_id
       WHERE c.name != '' AND a.region != ''
       GROUP BY customer, region
       ORDER BY customer, n DESC`
    );
    for (const r of rows) {
      if (!map.has(r.customer)) map.set(r.customer, r.region);
    }
  } catch {
    /* fall back to us-east-1 */
  }
  homeRegionsCache = { ts: Date.now(), map };
  return map;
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
    const uid = field("UID") || "cal_" + Math.random().toString(36).slice(2, 10);
    const summary = field("SUMMARY");
    const description = field("DESCRIPTION");
    const location = field("LOCATION");
    const dtstart = parseIcsDate(field("DTSTART"));
    const dtend = parseIcsDate(field("DTEND"));
    const status = field("STATUS");
    const transp = field("TRANSP");
    if (!summary || !dtstart) continue;
    if (isBusyCalendarEvent({ summary, status: status === "CANCELLED" ? "cancelled" : status, transparency: transp === "TRANSPARENT" ? "transparent" : transp })) continue;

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
      region: parsed.region || (summary.match(/[a-z]{2}-[a-z]+-[0-9]{1}/)?.[0] as string) || "us-east-1",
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

export interface PlannedEventQuery {
  /** Inclusive lower bound on starts_at (ISO string). */
  fromIso?: string;
  /** Exclusive upper bound on starts_at (ISO string). */
  toIso?: string;
  /** Restrict to a known set of event IDs (ignores the default 180-day window). */
  ids?: string[];
  limit?: number;
}

export async function listPlannedEvents(opts: PlannedEventQuery = {}): Promise<PlannedEvent[]> {
  await ensureSchema();
  try {
    const conditions: string[] = [];
    const params: Record<string, unknown> = {};

    if (opts.ids) {
      if (!opts.ids.length) return [];
      conditions.push("e.id IN ({ids:Array(String)})");
      params.ids = opts.ids;
    } else if (opts.fromIso || opts.toIso) {
      // Explicit date-range query: do not apply the default 180-day cutoff.
      if (opts.fromIso) {
        conditions.push("e.starts_at >= {from:String}");
        params.from = toChDt(opts.fromIso);
      }
      if (opts.toIso) {
        conditions.push("e.starts_at < {to:String}");
        params.to = toChDt(opts.toIso);
      }
    } else {
      conditions.push("e.starts_at >= now() - INTERVAL 180 DAY");
    }

    const limit = Math.min(20000, Math.max(1, Math.trunc(opts.limit ?? 5000)));
    const rows = await chSelect<CalendarRow>(
      `SELECT e.id, e.calendar_id, e.summary, e.description, e.location,
              e.starts_at, e.ends_at, e.region,
              coalesce(nullIf(o.customer_name, ''), e.customer) AS customer,
              coalesce(nullIf(o.customer_id, ''), '') AS customer_id,
              coalesce(o.source, '') AS customer_source,
              e.expected_traffic, e.expected_impact,
              coalesce(e.pre_buffer_hours, 2) AS pre_buffer_hours,
              coalesce(e.post_buffer_hours, 1) AS post_buffer_hours,
              e.manual_baseline_daily_usd,
              e.dedupe_of,
              e.raw_ics
       FROM eventscale.google_calendar_events e FINAL
       LEFT JOIN (
         SELECT event_id,
                argMax(customer_id, updated_at) AS customer_id,
                argMax(customer_name, updated_at) AS customer_name,
                argMax(source, updated_at) AS source
         FROM eventscale.calendar_event_customers
         GROUP BY event_id
       ) o ON e.id = o.event_id
       WHERE ${conditions.join(" AND ")}
       ORDER BY e.starts_at DESC
       LIMIT ${limit}`,
      params
    );
    const needsRegionFix = rows.some((r) => !KNOWN_REGIONS.has(String(r.region || "").toLowerCase()));
    const homeRegions = needsRegionFix ? await customerHomeRegions() : null;
    return rows.map((r) => mapRow(r, homeRegions));
  } catch (err) {
    console.error("[calendar] list failed:", err);
    return [];
  }
}

// Strip broadcast prefixes like "NV ", "IN:", "TY " and try customer matching.
export function matchCalendarEventCustomer(
  text: string,
  customers: CustomerRecord[]
): ReturnType<typeof matchCustomerFromText> {
  const direct = matchCustomerFromText(text, customers);
  if (direct) return direct;
  // Strip leading 1-3 uppercase letters optionally followed by : or space
  const stripped = text.replace(/^[A-Z]{1,3}[:\s]+/, "").trim();
  if (stripped !== text) {
    const after = matchCustomerFromText(stripped, customers);
    if (after) return after;
  }
  // Try each word individually as a last resort
  for (const word of text.split(/\s+/)) {
    if (word.length < 3) continue;
    const hit = matchCustomerFromText(word, customers);
    if (hit) return hit;
  }
  return null;
}

export async function resolveCalendarCustomer(text: string): Promise<string> {
  const customers = await listCustomerRecords();
  const mapped = matchCalendarEventCustomer(text, customers);
  if (mapped) return mapped.customer.name;
  const parsed = parseDescription(text);
  return parsed.customer || "Unmapped";
}

function nowSql(): string {
  return new Date().toISOString().slice(0, 19).replace("T", " ");
}

export async function assignEventCustomers(
  eventIds: string[],
  customerId: string,
  customerName: string,
  source: "manual" | "auto"
): Promise<void> {
  await ensureSchema();
  const updatedAt = nowSql();
  await chInsertRows(
    "eventscale.calendar_event_customers",
    eventIds.map((event_id) => ({ event_id, customer_id: customerId, customer_name: customerName, source, updated_at: updatedAt }))
  );
  // Also update the base column so cost queries that read customer directly stay consistent
  const inList = eventIds.map((id) => `'${esc(id)}'`).join(",");
  await chExec(
    `ALTER TABLE eventscale.google_calendar_events UPDATE customer = {name:String} WHERE id IN (${inList})`,
    { name: customerName }
  );
}

export async function rematchAllEvents(): Promise<{ matched: number; total: number }> {
  await ensureSchema();
  const customers = await listCustomerRecords();
  if (!customers.length) return { matched: 0, total: 0 };

  const eventRows = await chSelect<{ id: string; summary: string; description: string; location: string }>(
    `SELECT id, summary, description, location FROM eventscale.google_calendar_events FINAL`
  ).catch(() => [] as Array<{ id: string; summary: string; description: string; location: string }>);

  // Preserve manually assigned / ignored events during re-match.
  const existingOverrides = await chSelect<{ event_id: string; customer_name: string; source: string }>(
    `SELECT event_id, argMax(customer_name, updated_at) AS customer_name, argMax(source, updated_at) AS source
     FROM eventscale.calendar_event_customers GROUP BY event_id`
  ).catch(() => [] as Array<{ event_id: string; customer_name: string; source: string }>);
  const protectedIds = new Set(
    existingOverrides
      .filter((o) => o.customer_name === "__IGNORE__" || o.source === "manual")
      .map((o) => o.event_id)
  );

  // Group by matched customer to batch inserts
  const byCustomer = new Map<string, { ids: string[]; name: string }>();
  let matched = 0;
  for (const row of eventRows) {
    if (protectedIds.has(row.id)) continue;
    const text = `${row.summary} ${row.description} ${row.location}`;
    const hit = matchCalendarEventCustomer(text, customers);
    if (!hit) continue;
    matched++;
    const existing = byCustomer.get(hit.customer.id);
    if (existing) existing.ids.push(row.id);
    else byCustomer.set(hit.customer.id, { ids: [row.id], name: hit.customer.name });
  }

  for (const [customerId, { ids, name }] of byCustomer) {
    // Process in chunks of 500 to avoid overly long IN lists
    for (let i = 0; i < ids.length; i += 500) {
      await assignEventCustomers(ids.slice(i, i + 500), customerId, name, "auto");
    }
  }

  return { matched, total: eventRows.length };
}

function toChDt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 19).replace("T", " ");
  return d.toISOString().slice(0, 19).replace("T", " ");
}

export async function persistPlannedEvents(events: Array<Omit<PlannedEvent, "status">>): Promise<number> {
  await ensureSchema();
  if (!events.length) return 0;
  const existing = await chSelect<{
    id: string;
    summary: string;
    starts_at: string;
    ends_at: string;
    customer: string;
    pre_buffer_hours: string | number;
    post_buffer_hours: string | number;
    manual_baseline_daily_usd: string | number | null;
    dedupe_of: string;
  }>(
    `SELECT id, summary, starts_at, ends_at, customer,
            coalesce(pre_buffer_hours, 2) AS pre_buffer_hours,
            coalesce(post_buffer_hours, 1) AS post_buffer_hours,
            manual_baseline_daily_usd,
            dedupe_of
     FROM eventscale.google_calendar_events FINAL`
  );
  const existingById = new Map(existing.map((r) => [r.id, r]));
  const ignoredRows = await chSelect<{ event_id: string }>(
    `SELECT event_id FROM eventscale.calendar_event_customers FINAL WHERE customer_name = '__IGNORE__'`
  ).catch(() => [] as Array<{ event_id: string }>);
  const ignoredIds = new Set(ignoredRows.map((r) => r.event_id));

  // Build fingerprint → canonical event ID from existing non-ignored events.
  const canonicalByFp = new Map<string, string>();
  const backfill: Array<{ id: string; canonicalId: string }> = [];
  for (const row of existing.slice().sort((a, b) => a.id.localeCompare(b.id))) {
    if (ignoredIds.has(row.id)) continue;
    const fp = exactEventFingerprint({
      customer: row.customer,
      summary: row.summary,
      startsAt: row.starts_at,
      endsAt: row.ends_at,
    });
    if (!canonicalByFp.has(fp)) {
      canonicalByFp.set(fp, row.id);
    } else if (row.dedupe_of !== canonicalByFp.get(fp)) {
      // Existing exact duplicate from an earlier sync: mark it for auto-dedupe.
      backfill.push({ id: row.id, canonicalId: canonicalByFp.get(fp)! });
    }
  }

  const now = toChDt(new Date().toISOString());
  const insertedDedupe: Array<{ id: string; canonicalId: string }> = [];
  await chInsertRows(
    "eventscale.google_calendar_events",
    events.map((e) => {
      const prev = existingById.get(e.id);
      const fp = exactEventFingerprint({
        customer: e.customer,
        summary: e.summary,
        startsAt: e.startsAt,
        endsAt: e.endsAt,
      });
      let canonical = canonicalByFp.get(fp);
      let dedupeOf = "";
      if (canonical && canonical !== e.id) {
        dedupeOf = canonical;
      } else if (!canonical) {
        canonical = e.id;
        canonicalByFp.set(fp, e.id);
      }
      if (!dedupeOf && prev?.dedupe_of && prev.dedupe_of !== e.id && existingById.has(prev.dedupe_of)) {
        dedupeOf = prev.dedupe_of;
      }
      if (dedupeOf && dedupeOf !== e.id) {
        insertedDedupe.push({ id: e.id, canonicalId: dedupeOf });
      }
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
        manual_baseline_daily_usd:
          prev?.manual_baseline_daily_usd != null && prev.manual_baseline_daily_usd !== ""
            ? Number(prev.manual_baseline_daily_usd)
            : e.manualBaselineDailyUsd ?? null,
        dedupe_of: dedupeOf,
      };
    })
  );

  // Backfill stored dedupe links for previously imported exact duplicates.
  for (const item of backfill) {
    if (insertedDedupe.some((x) => x.id === item.id)) continue;
    await setEventDedupeOf([item.id], item.canonicalId);
  }
  void import("@/lib/event-calendar").then((m) => m.invalidateEventAnalysisCache()).catch(() => {});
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
  await clickhouse.command({ query: "TRUNCATE TABLE eventscale.calendar_event_customers" }).catch(() => {});
  try {
    const m = await import("@/lib/event-calendar");
    m.invalidateEventAnalysisCache();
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

// ClickHouse DateTime('UTC') columns serialize as "YYYY-MM-DD HH:MM:SS" with
// no timezone suffix. `new Date(raw)` would parse that as *local* time and
// shift every event window by the server's UTC offset. Always normalize to an
// explicit UTC ISO string before doing any date math or sending to clients.
function chDateTimeToIso(value: string): string {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const hasTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw);
  const isoCandidate = raw.includes("T") ? raw : raw.replace(" ", "T");
  const dt = new Date(hasTz ? isoCandidate : isoCandidate + "Z");
  return Number.isNaN(dt.getTime()) ? raw : dt.toISOString();
}

function mapRow(r: CalendarRow, homeRegions?: Map<string, string> | null): PlannedEvent {
  const startsAtIso = chDateTimeToIso(r.starts_at);
  const endsAtIso = chDateTimeToIso(r.ends_at);
  const startsAt = new Date(startsAtIso).getTime();
  const endsAt = new Date(endsAtIso).getTime();
  const nowMs = Date.now();
  const status: PlannedEvent["status"] = startsAt <= nowMs && endsAt > nowMs ? "active" : startsAt > nowMs ? "upcoming" : "past";
  const rawRegion = String(r.region || "");
  const region = KNOWN_REGIONS.has(rawRegion.toLowerCase())
    ? rawRegion
    : (homeRegions?.get(String(r.customer || "").toLowerCase()) || "us-east-1");
  return {
    id: r.id,
    calendarId: r.calendar_id,
    summary: r.summary,
    description: r.description,
    location: r.location || "",
    startsAt: startsAtIso,
    endsAt: endsAtIso,
    region,
    customer: r.customer || "Unmapped",
    customerId: r.customer_id || "",
    customerSource: r.customer_source || "",
    expectedTraffic: Number(r.expected_traffic) || 0,
    expectedImpact: Number(r.expected_impact) || 0,
    preBufferHours: Number(r.pre_buffer_hours ?? 2) || 0,
    postBufferHours: Number(r.post_buffer_hours ?? 1) || 0,
    manualBaselineDailyUsd:
      r.manual_baseline_daily_usd == null || r.manual_baseline_daily_usd === ""
        ? null
        : Number(r.manual_baseline_daily_usd),
    dedupeOf: r.dedupe_of || undefined,
    source: r.raw_ics ? "ics" : "calendar",
    status,
  };
}

export async function setEventManualBaseline(eventId: string, dailyUsd: number | null): Promise<void> {
  await ensureSchema();
  await clickhouse.command({
    query: `INSERT INTO eventscale.google_calendar_events
      (id, calendar_id, summary, description, location, starts_at, ends_at, region, customer,
       expected_traffic, expected_impact, pre_buffer_hours, post_buffer_hours, raw_ics, imported_at,
       manual_baseline_daily_usd, dedupe_of)
      SELECT id, calendar_id, summary, description, location, starts_at, ends_at, region, customer,
             expected_traffic, expected_impact, pre_buffer_hours, post_buffer_hours, raw_ics, now(),
             ${dailyUsd == null ? "NULL" : Number(dailyUsd)}, dedupe_of
      FROM eventscale.google_calendar_events FINAL WHERE id = {id:String}`,
    query_params: { id: eventId },
  });
}

export async function setEventDedupeOf(eventIds: string[], dedupeOf: string | null): Promise<void> {
  await ensureSchema();
  for (const eventId of eventIds) {
    await clickhouse.command({
      query: `INSERT INTO eventscale.google_calendar_events
        (id, calendar_id, summary, description, location, starts_at, ends_at, region, customer,
         expected_traffic, expected_impact, pre_buffer_hours, post_buffer_hours, raw_ics, imported_at,
         manual_baseline_daily_usd, dedupe_of)
        SELECT id, calendar_id, summary, description, location, starts_at, ends_at, region, customer,
               expected_traffic, expected_impact, pre_buffer_hours, post_buffer_hours, raw_ics, now(),
               manual_baseline_daily_usd, '${dedupeOf ? dedupeOf.replace(/[^a-zA-Z0-9_]/g, "") : ""}'
        FROM eventscale.google_calendar_events FINAL WHERE id = {id:String}`,
      query_params: { id: eventId },
    });
  }
}

// Update one event's analysis window (pre/post buffer hours, individually).
export async function updateEventBuffers(id: string, preBufferHours: number, postBufferHours: number): Promise<void> {
  await clickhouse.command({
    query: `INSERT INTO eventscale.google_calendar_events
      (id, calendar_id, summary, description, location, starts_at, ends_at, region, customer,
       expected_traffic, expected_impact, pre_buffer_hours, post_buffer_hours, raw_ics, imported_at,
       manual_baseline_daily_usd, dedupe_of)
      SELECT id, calendar_id, summary, description, location, starts_at, ends_at, region, customer,
             expected_traffic, expected_impact, {pre:Float64}, {post:Float64}, raw_ics, now(),
             manual_baseline_daily_usd, dedupe_of
      FROM eventscale.google_calendar_events FINAL WHERE id = {id:String}`,
    query_params: { id, pre: preBufferHours, post: postBufferHours },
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
