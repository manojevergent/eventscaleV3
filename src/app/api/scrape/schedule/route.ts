import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { getSetting, setSetting } from "@/lib/app-settings";
import { SCHEDULE_KEY, restartScrapeScheduler } from "@/lib/scrape-scheduler";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "scrape.view");
  if (guard.denied) return guard.denied;
  const stored = await getSetting(SCHEDULE_KEY);
  const envOverride = process.env.SCRAPE_INTERVAL_HOURS != null
    ? Number(process.env.SCRAPE_INTERVAL_HOURS)
    : null;
  const hours = envOverride != null ? envOverride : stored != null ? Number(stored) : 6;
  return NextResponse.json({ ok: true, intervalHours: hours, envOverride: envOverride != null, stored });
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "scrape.run");
  if (guard.denied) return guard.denied;
  const body = await request.json().catch(() => ({}));
  const hours = Math.max(0, Number(body.intervalHours) || 0);
  await setSetting(SCHEDULE_KEY, String(hours));
  await restartScrapeScheduler();
  return NextResponse.json({ ok: true, intervalHours: hours });
}
