// Auto-scrape scheduler. Started once at app boot from instrumentation.ts.
// Interval is read from: app_settings "scrape_interval_hours" or env
// SCRAPE_INTERVAL_HOURS. 0 / "off" disables auto-scrape.

import { getSetting } from "@/lib/app-settings";

export const SCHEDULE_KEY = "scrape_interval_hours";

const globalState = globalThis as unknown as { __scrapeTimer?: ReturnType<typeof setTimeout> | null };

async function getIntervalHours(): Promise<number> {
  const envVal = Number(process.env.SCRAPE_INTERVAL_HOURS);
  if (Number.isFinite(envVal) && envVal >= 0) return envVal;
  const dbVal = await getSetting(SCHEDULE_KEY);
  if (dbVal !== null) return Math.max(0, Number(dbVal) || 0);
  return 6; // default: every 6 hours
}

async function runScrape() {
  try {
    const { scrapeAll } = await import("@/lib/scraper");
    console.log("[scrape-scheduler] auto-scrape starting");
    const results = await scrapeAll();
    console.log(`[scrape-scheduler] auto-scrape done: ${results.length} account(s)`);
  } catch (err) {
    console.error("[scrape-scheduler] auto-scrape failed:", err instanceof Error ? err.message : err);
  }
}

async function scheduleNext() {
  const hours = await getIntervalHours();
  if (!hours) {
    console.log("[scrape-scheduler] auto-scrape disabled (interval=0)");
    return;
  }
  const ms = hours * 3600 * 1000;
  console.log(`[scrape-scheduler] next auto-scrape in ${hours}h`);
  globalState.__scrapeTimer = setTimeout(async () => {
    await runScrape();
    await scheduleNext(); // reschedule (re-reads interval in case it changed)
  }, ms);
}

export async function startScrapeScheduler() {
  if (globalState.__scrapeTimer !== undefined) return; // already started
  globalState.__scrapeTimer = null; // mark as started
  await scheduleNext();
}

export async function restartScrapeScheduler() {
  if (globalState.__scrapeTimer) {
    clearTimeout(globalState.__scrapeTimer);
    globalState.__scrapeTimer = null;
  }
  await scheduleNext();
}
