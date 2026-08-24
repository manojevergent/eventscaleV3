import { NextResponse } from "next/server";

// Short-lived, browser-private cache for expensive read-only aggregate
// endpoints (forecasts, cross-table rollups). `private` keeps shared proxies
// from caching per-user financial data; the short window just absorbs
// duplicate fetches from re-renders, tab switches, and back/forward nav.
export function cachedJson<T>(data: T, maxAgeSeconds = 30, init?: ResponseInit): NextResponse {
  return NextResponse.json(data, {
    ...init,
    headers: {
      ...init?.headers,
      "Cache-Control": `private, max-age=${maxAgeSeconds}, stale-while-revalidate=${maxAgeSeconds * 3}`,
    },
  });
}
