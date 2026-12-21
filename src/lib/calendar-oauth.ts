import { createHmac, randomBytes, timingSafeEqual } from "crypto";
import { google, type calendar_v3 } from "googleapis";
import { readAppConfig, upsertAppConfig } from "@/lib/app-config";
import { persistGoogleApiEvents } from "@/lib/calendar";

export const SCHEDULED_LIVE_EVENTS_NAME = "scheduled live events";

const REFRESH_KEY = "gcal_refresh_token";
const ACCESS_KEY = "gcal_access_token";
const EXPIRY_KEY = "gcal_token_expiry";
const EMAIL_KEY = "gcal_email";
const CAL_ID_KEY = "gcal_calendar_id";
const CAL_NAME_KEY = "gcal_calendar_name";
const CONNECTED_KEY = "gcal_connected_at";

export interface CalendarOauthStatus {
  appConfigured: boolean;
  connected: boolean;
  email: string;
  calendarId: string;
  calendarName: string;
  connectedAt: string;
}

function publicOrigin(): string {
  return (process.env.NEXTAUTH_URL || "http://localhost:3000").replace(/\/$/, "");
}

export function calendarOauthRedirectUri(): string {
  return `${publicOrigin()}/api/calendar/oauth/callback`;
}

function oauthClient() {
  const id = process.env.GOOGLE_CLIENT_ID || "";
  const secret = process.env.GOOGLE_CLIENT_SECRET || "";
  if (!id || !secret) {
    throw new Error("GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are required for Calendar OAuth.");
  }
  return new google.auth.OAuth2(id, secret, calendarOauthRedirectUri());
}

export function isCalendarOauthAppConfigured(): boolean {
  return !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

export function createOauthState(): string {
  const nonce = randomBytes(16).toString("hex");
  const sig = createHmac("sha256", process.env.NEXTAUTH_SECRET || "dev").update(nonce).digest("hex");
  return `${nonce}.${sig}`;
}

export function verifyOauthState(state: string): boolean {
  const [nonce, sig] = String(state || "").split(".");
  if (!nonce || !sig) return false;
  const expected = createHmac("sha256", process.env.NEXTAUTH_SECRET || "dev").update(nonce).digest("hex");
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export function calendarAuthUrl(state: string): string {
  return oauthClient().generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: true,
    state,
    scope: [
      "https://www.googleapis.com/auth/calendar.readonly",
      "https://www.googleapis.com/auth/userinfo.email",
    ],
  });
}

export async function getCalendarOauthStatus(): Promise<CalendarOauthStatus> {
  const cfg = await readAppConfig().catch(() => ({} as Record<string, string>));
  return {
    appConfigured: isCalendarOauthAppConfigured(),
    connected: !!cfg[REFRESH_KEY],
    email: cfg[EMAIL_KEY] || "",
    calendarId: cfg[CAL_ID_KEY] || "",
    calendarName: cfg[CAL_NAME_KEY] || "",
    connectedAt: cfg[CONNECTED_KEY] || "",
  };
}

export async function disconnectCalendarOauth(): Promise<void> {
  await upsertAppConfig({
    [REFRESH_KEY]: "",
    [ACCESS_KEY]: "",
    [EXPIRY_KEY]: "",
    [EMAIL_KEY]: "",
    [CAL_ID_KEY]: "",
    [CAL_NAME_KEY]: "",
    [CONNECTED_KEY]: "",
  });
}

export async function exchangeCalendarCode(code: string): Promise<CalendarOauthStatus> {
  const client = oauthClient();
  const { tokens } = await client.getToken(code);
  if (!tokens.refresh_token && !tokens.access_token) {
    throw new Error("Google did not return an OAuth token. Reconnect and grant calendar access.");
  }
  client.setCredentials(tokens);
  let email = "";
  try {
    const oauth2 = google.oauth2({ version: "v2", auth: client });
    const me = await oauth2.userinfo.get();
    email = me.data.email || "";
  } catch {
    email = "";
  }

  const prev = await readAppConfig().catch(() => ({} as Record<string, string>));
  const refresh = tokens.refresh_token || prev[REFRESH_KEY] || "";
  if (!refresh) {
    throw new Error("Google did not return a refresh token. Revoke EventScale in Google Account permissions and connect again.");
  }

  await upsertAppConfig({
    [REFRESH_KEY]: refresh,
    [ACCESS_KEY]: tokens.access_token || "",
    [EXPIRY_KEY]: tokens.expiry_date ? String(tokens.expiry_date) : "",
    [EMAIL_KEY]: email,
    [CONNECTED_KEY]: new Date().toISOString(),
    // A fresh OAuth connection may be a different Google account/credentials;
    // discard the previous calendar selection so the user explicitly picks one.
    [CAL_ID_KEY]: "",
    [CAL_NAME_KEY]: "",
  });

  // ponytail: fire-and-forget — tokens are stored; don't block the redirect on a full calendar fetch
  void syncScheduledLiveEvents().catch((err) => console.error("[gcal-oauth] background sync failed:", err));
  return getCalendarOauthStatus();
}

async function authedCalendar() {
  const cfg = await readAppConfig();
  const refresh = cfg[REFRESH_KEY];
  if (!refresh) throw new Error("Google Calendar is not connected.");
  const client = oauthClient();
  client.setCredentials({
    refresh_token: refresh,
    access_token: cfg[ACCESS_KEY] || undefined,
    expiry_date: cfg[EXPIRY_KEY] ? Number(cfg[EXPIRY_KEY]) : undefined,
  });
  client.on("tokens", (tokens) => {
    const patch: Record<string, string> = {};
    if (tokens.access_token) patch[ACCESS_KEY] = tokens.access_token;
    if (tokens.expiry_date) patch[EXPIRY_KEY] = String(tokens.expiry_date);
    if (tokens.refresh_token) patch[REFRESH_KEY] = tokens.refresh_token;
    if (Object.keys(patch).length) {
      void upsertAppConfig(patch).catch((err) => console.error("[gcal-oauth] token persist failed:", err));
    }
  });
  return google.calendar({ version: "v3", auth: client });
}

function matchesScheduledLiveEvents(summary: string): boolean {
  const name = summary.trim().toLowerCase();
  return name === SCHEDULED_LIVE_EVENTS_NAME || name.includes(SCHEDULED_LIVE_EVENTS_NAME);
}

async function findScheduledLiveEventsCalendar(cal: Awaited<ReturnType<typeof authedCalendar>>) {
  const names: string[] = [];
  let pageToken: string | undefined;
  do {
    const res = await cal.calendarList.list({ maxResults: 100, pageToken });
    for (const item of res.data.items || []) {
      const summary = item.summary || "";
      names.push(summary);
      if (item.id && matchesScheduledLiveEvents(summary)) {
        return { id: item.id, name: summary, names };
      }
    }
    pageToken = res.data.nextPageToken || undefined;
  } while (pageToken);
  return { id: "", name: "", names };
}

export async function listVisibleCalendars(): Promise<Array<{ id: string; name: string; primary?: boolean }>> {
  const cal = await authedCalendar();
  const out: Array<{ id: string; name: string; primary?: boolean }> = [];
  let pageToken: string | undefined;
  do {
    const res = await cal.calendarList.list({ maxResults: 100, pageToken });
    for (const item of res.data.items || []) {
      if (item.id) out.push({ id: item.id, name: item.summary || "Untitled calendar", primary: !!item.primary });
    }
    pageToken = res.data.nextPageToken || undefined;
  } while (pageToken);
  return out;
}

export async function setCalendarSelection(calendarId: string, name: string): Promise<void> {
  await upsertAppConfig({ [CAL_ID_KEY]: calendarId, [CAL_NAME_KEY]: name || "" });
}

export async function syncScheduledLiveEvents(): Promise<{ ok: boolean; imported: number; detail: string; calendarName?: string }> {
  try {
    const cal = await authedCalendar();
    const cfg = await readAppConfig();
    const selectedId = cfg[CAL_ID_KEY] || "";

    let found: { id: string; name: string; names: string[] };
    if (selectedId) {
      const all = await listVisibleCalendars();
      const match = all.find((c) => c.id === selectedId);
      found = match
        ? { id: match.id, name: match.name, names: all.map((c) => c.name) }
        : await findScheduledLiveEventsCalendar(cal);
    } else {
      found = await findScheduledLiveEventsCalendar(cal);
    }

    if (!found.id) {
      const listed = found.names.length ? found.names.slice(0, 12).join(", ") : "none visible";
      return {
        ok: false,
        imported: 0,
        detail: `No calendar selected and none named “Scheduled Live Events” found. Pick a calendar to sync. Visible calendars: ${listed}.`,
      };
    }

    if (!selectedId) {
      await upsertAppConfig({ [CAL_ID_KEY]: found.id, [CAL_NAME_KEY]: found.name });
    }

    const timeMin = new Date(Date.now() - 180 * 86400000).toISOString();
    const timeMax = new Date(Date.now() + 90 * 86400000).toISOString();
    const items: calendar_v3.Schema$Event[] = [];
    let pageToken: string | undefined;
    do {
      const res = await cal.events.list({
        calendarId: found.id,
        timeMin,
        timeMax,
        singleEvents: true,
        orderBy: "startTime",
        maxResults: 250,
        pageToken,
      });
      items.push(...(res.data.items || []));
      pageToken = res.data.nextPageToken || undefined;
    } while (pageToken);

    const imported = await persistGoogleApiEvents(items, found.id);
    return {
      ok: true,
      imported,
      calendarName: found.name,
      detail: `Synced ${imported} event(s) from “${found.name}”. Customer names are matched from Assets mapping.`,
    };
  } catch (err) {
    console.error("[gcal-oauth] sync failed:", err);
    return {
      ok: false,
      imported: 0,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}
