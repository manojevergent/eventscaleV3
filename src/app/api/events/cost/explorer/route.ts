import { NextRequest, NextResponse } from "next/server";
import { queryCostExplorer } from "@/lib/cost-explorer";

// GET /api/events/cost/explorer?from=ISO&to=ISO
// Returns the adaptive-bucket per-hour cost series for the window plus event
// overlays and service/region breakdowns. The frontend uses this to power the
// drag-to-zoom chart (zoom = a narrower from/to window).
export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const from = sp.get("from");
    const to = sp.get("to");
    if (!from || !to) {
      return NextResponse.json({ error: "from and to (ISO timestamps) are required" }, { status: 400 });
    }
    const fromMs = new Date(from).getTime();
    const toMs = new Date(to).getTime();
    if (Number.isNaN(fromMs) || Number.isNaN(toMs) || toMs <= fromMs) {
      return NextResponse.json({ error: "invalid window: to must be after from" }, { status: 400 });
    }
    const payload = await queryCostExplorer(from, to, sp.get("customer") || "");
    return NextResponse.json(payload);
  } catch (err) {
    console.error("[events/cost/explorer] failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
