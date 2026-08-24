import { NextRequest, NextResponse } from "next/server";
import { alertHistory, listRules, resolveAlert } from "@/lib/alert-rules";
import { requireRole, auditLog } from "@/lib/guard";

// GET: alert event history + rollup for the page header.
// POST: manually resolve an active alert by id.
export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "alert.rules.view");
  if (guard.denied) return guard.denied;
  try {
    const events = await alertHistory();
    const rules = await listRules();
    const now = Date.now();
    const active = events.filter((e) => e.status === "active");
    const fired24h = events.filter((e) => now - new Date(e.firedAt).getTime() < 24 * 3600000);
    const fired7d = events.filter((e) => now - new Date(e.firedAt).getTime() < 7 * 24 * 3600000);
    const bySeverity = new Map<string, number>();
    for (const e of events) bySeverity.set(e.severity, (bySeverity.get(e.severity) || 0) + 1);
    const channelStats = new Map<string, { ok: number; fail: number }>();
    for (const e of events) {
      for (const [ch, ok] of Object.entries(e.delivery)) {
        const s = channelStats.get(ch) || { ok: 0, fail: 0 };
        if (ok) s.ok += 1;
        else s.fail += 1;
        channelStats.set(ch, s);
      }
    }
    return NextResponse.json({
      events,
      summary: {
        totalEvents: events.length,
        active,
        fired24h: fired24h.length,
        fired7d: fired7d.length,
        enabledRules: rules.filter((r) => r.enabled).length,
        totalRules: rules.length,
        bySeverity: Object.fromEntries(bySeverity),
        channels: Object.fromEntries(channelStats),
      },
    });
  } catch (err) {
    console.error("[alert-events] list failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "alert.rules.manage");
  if (guard.denied) return guard.denied;
  try {
    const { id } = await request.json().catch(() => ({}));
    if (!id) return NextResponse.json({ error: "Missing alert id" }, { status: 400 });
    await resolveAlert(id);
    await auditLog({
      actor: guard.role || "admin",
      role: guard.role || "admin",
      action: "alert.events.resolve",
      resource: "/api/alert-events",
      detail: `Alert ${id} resolved manually`,
    });
    return NextResponse.json({ ok: true, id });
  } catch (err) {
    console.error("[alert-events] resolve failed:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
