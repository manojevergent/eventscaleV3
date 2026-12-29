import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { getNonEventIncrementalCost } from "@/lib/non-event-cost";

const DAY_MS = 86400000;

function parseMs(raw: string | null): number {
  const s = String(raw || "").trim();
  if (!s) return NaN;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(s)) {
    return new Date(s.slice(0, 19).replace(" ", "T") + "Z").getTime();
  }
  return new Date(s).getTime();
}

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "calendar.events.view");
  if (guard.denied) return guard.denied;

  try {
    const sp = request.nextUrl.searchParams;
    const now = Date.now();
    const toRaw = parseMs(sp.get("to"));
    const toMs = Number.isFinite(toRaw) ? toRaw : now;
    const fromRaw = parseMs(sp.get("from"));
    const fromMs = Number.isFinite(fromRaw) ? fromRaw : toMs - 180 * DAY_MS;
    const customer = sp.get("customer") || undefined;

    if (toMs <= fromMs) {
      return NextResponse.json({ ok: false, error: "Invalid date range" }, { status: 400 });
    }

    const result = await getNonEventIncrementalCost({ fromMs, toMs, customer });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error("[api/calendar/non-event-cost] failed:", err);
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Failed to compute non-event cost" },
      { status: 500 }
    );
  }
}
