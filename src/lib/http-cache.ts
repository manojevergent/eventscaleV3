import { NextResponse } from "next/server";

// Short-lived, browser-private cache for expensive read-only aggregate
// endpoints (forecasts, cross-table rollups). `private` keeps shared proxies
// from caching per-user financial data; the short window just absorbs
// duplicate fetches from re-renders, tab switches, and back/forward nav.
export function cachedJson<T>(data: T, maxAgeSeconds = 30, init?: ResponseInit): NextResponse {
  // Normalise init.headers regardless of whether it is a plain object, an
  // array of tuples, or a Headers instance — spread only works on plain objects.
  const baseHeaders: Record<string, string> =
    !init?.headers ? {}
    : init.headers instanceof Headers ? Object.fromEntries(init.headers.entries())
    : Array.isArray(init.headers) ? Object.fromEntries(init.headers)
    : (init.headers as Record<string, string>);
  return NextResponse.json(data, {
    ...init,
    headers: {
      ...baseHeaders,
      "Cache-Control": `private, max-age=${maxAgeSeconds}, stale-while-revalidate=${maxAgeSeconds * 3}`,
    },
  });
}
