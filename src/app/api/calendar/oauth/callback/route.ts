import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { exchangeCalendarCode, verifyOauthState } from "@/lib/calendar-oauth";

function dest(request: NextRequest, params: Record<string, string>) {
  const url = new URL("/dashboard/planned-events", request.nextUrl.origin);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url;
}

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "calendar.oauth.callback");
  if (guard.denied) return NextResponse.redirect(dest(request, { gcal: "error", detail: "Sign in required" }));

  const sp = request.nextUrl.searchParams;
  const err = sp.get("error");
  if (err) {
    return NextResponse.redirect(dest(request, { gcal: "error", detail: err }));
  }

  const code = sp.get("code") || "";
  const state = sp.get("state") || "";
  const cookie = request.cookies.get("es_gcal_oauth")?.value || "";
  if (!code || !state || state !== cookie || !verifyOauthState(state)) {
    return NextResponse.redirect(dest(request, { gcal: "error", detail: "OAuth state mismatch. Try connecting again." }));
  }

  try {
    await exchangeCalendarCode(code);
    const res = NextResponse.redirect(dest(request, { gcal: "ok" }));
    res.cookies.set("es_gcal_oauth", "", { path: "/api/calendar/oauth", maxAge: 0 });
    return res;
  } catch (e) {
    const detail = e instanceof Error ? e.message : "OAuth exchange failed";
    return NextResponse.redirect(dest(request, { gcal: "error", detail: detail.slice(0, 180) }));
  }
}
