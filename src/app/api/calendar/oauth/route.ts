import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { calendarAuthUrl, createOauthState, isCalendarOauthAppConfigured } from "@/lib/calendar-oauth";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "calendar.oauth.start");
  if (guard.denied) return guard.denied;

  if (!isCalendarOauthAppConfigured()) {
    const dest = new URL("/dashboard/planned-events", request.nextUrl.origin);
    dest.searchParams.set("gcal", "error");
    dest.searchParams.set("detail", "Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, then enable the Google Calendar API.");
    return NextResponse.redirect(dest);
  }

  const state = createOauthState();
  const res = NextResponse.redirect(calendarAuthUrl(state));
  const isHttps = process.env.NEXTAUTH_URL?.startsWith("https://") === true;
  if (!isHttps && process.env.NODE_ENV === "production") {
    throw new Error("OAuth requires NEXTAUTH_URL with https:// in production");
  }
  res.cookies.set("es_gcal_oauth", state, {
    httpOnly: true,
    sameSite: "lax",
    secure: isHttps,
    path: "/api/calendar/oauth",
    maxAge: 600,
  });
  return res;
}
