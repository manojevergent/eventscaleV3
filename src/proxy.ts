// Proxy (Next.js 16 renamed the middleware convention to proxy; the file runs
// before matching routes on the Node runtime). Requires an authenticated
// session for /api/* and enforces the role map centrally so handlers can't
// silently default-open.

import { NextResponse } from "next/server";
import { auth } from "@/lib/auth-edge";
import { getAllowedRedirect, canAccess } from "@/lib/rbac";

export default auth((req) => {
  const isLoggedIn = !!req.auth;
  const { pathname } = req.nextUrl;
  const isLoginPage = pathname.startsWith("/login");
  const role = (req.auth?.user as { role?: string } | undefined)?.role || "anon";
  const start = performance.now();

  const logReq = (status: number) => {
    try {
      console.log(`[req] ${req.method} ${pathname} ${Math.round(performance.now() - start)}ms status=${status} role=${role}`);
    } catch {
      // Logging must never break the request path.
    }
  };

  // API routes: require an authenticated session (auth callback excluded) and
  // enforce the role map centrally so handlers can't silently default-open.
  const publicApi =
    pathname.startsWith("/api/invite/accept") ||
    pathname.startsWith("/api/password-reset") ||
    (pathname.startsWith("/api/v1") && (req.headers.get("authorization") || "").toLowerCase().startsWith("bearer es1."));

  if (pathname.startsWith("/api") && !pathname.startsWith("/api/auth") && !publicApi) {
    if (!isLoggedIn) {
      logReq(401);
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const role = (req.auth?.user as { role?: string } | undefined)?.role;
    if (!canAccess(role, pathname)) {
      logReq(403);
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
  }

  if (pathname.startsWith("/dashboard") && !isLoggedIn) {
    logReq(307);
    return Response.redirect(new URL("/login", req.nextUrl.origin));
  }
  if (isLoggedIn && isLoginPage) {
    logReq(307);
    return Response.redirect(new URL("/dashboard/overview", req.nextUrl.origin));
  }
  if (isLoggedIn && pathname.startsWith("/dashboard")) {
    const role = (req.auth?.user as { role?: string } | undefined)?.role;
    const redirect = getAllowedRedirect(role, pathname);
    if (redirect) {
      logReq(307);
      return Response.redirect(new URL(redirect, req.nextUrl.origin));
    }
  }

  logReq(200);
});

export const config = {
  matcher: ["/dashboard/:path*", "/api/:path*", "/login"],
};
