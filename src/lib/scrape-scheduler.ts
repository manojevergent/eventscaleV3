// Automatic scrape/cost-ledger sync scheduler.
// Started once at app boot from instrumentation.ts. Default interval: 1 hour.
// Override with SCRAPE_INTERVAL_HOURS env var (0 / "off" disables it).

const DEFAULT_INTERVAL_HOURS = 1;

const globalState = globalThis as unknown as {
  __scrapeTimer?: ReturnType<typeof setTimeout> | null;
  __scrapeRunning?: boolean;
};

function getIntervalHours(): number {
  const raw = process.env.SCRAPE_INTERVAL_HOURS;
  if (raw != null && raw !== "") {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return DEFAULT_INTERVAL_HOURS;
}

async function runScrape(reason: string): Promise<void> {
  if (globalState.__scrapeRunning) return;
  globalState.__scrapeRunning = true;
  try {
    const { scrapeAll } = await import("@/lib/scraper");
    console.log(`[scrape-scheduler] auto-sync starting (${reason})`);
    const results = await scrapeAll();
    const errors = results.filter((r) => r.status === "error").length;
    console.log(`[scrape-scheduler] auto-sync done: ${results.length} account(s)${errors ? `, ${errors} error(s)` : ""}`);
  } catch (err) {
    console.error("[scrape-scheduler] auto-sync failed:", err instanceof Error ? err.message : err);
  } finally {
    globalState.__scrapeRunning = false;
  }
}

async function initialDelayMs(): Promise<number> {
  const hours = getIntervalHours();
  if (!hours) return 0;
  const intervalMs = hours * 3600 * 1000;
  try {
    const { listAccounts } = await import("@/lib/accounts");
    const accounts = await listAccounts(false);
    if (!accounts.length) return intervalMs;
    const times = accounts
      .map((a) => (a.lastSyncAt ? new Date(a.lastSyncAt.replace(" ", "T") + (a.lastSyncAt.includes("Z") ? "" : "Z")).getTime() : 0))
      .filter((t) => Number.isFinite(t) && t > 0);
    if (!times.length) return 10_000;
    const newest = Math.max(...times);
    const elapsed = Date.now() - newest;
    if (elapsed >= intervalMs) return 10_000;
    return Math.max(10_000, intervalMs - elapsed);
  } catch {
    return intervalMs;
  }
}

async function scheduleNext(delayMs?: number): Promise<void> {
  const hours = getIntervalHours();
  if (!hours) {
    console.log("[scrape-scheduler] auto-sync disabled (interval=0)");
    return;
  }
  const delay = delayMs ?? (await initialDelayMs());
  console.log(`[scrape-scheduler] next auto-sync in ${Math.max(1, Math.round(delay / 60000))} minute(s)`);
  globalState.__scrapeTimer = setTimeout(async () => {
    await runScrape("scheduled");
    await scheduleNext(hours * 3600 * 1000);
  }, delay);
  globalState.__scrapeTimer.unref?.();
}

export async function startScrapeScheduler(): Promise<void> {
  if (globalState.__scrapeTimer !== undefined) return;
  globalState.__scrapeTimer = null; // mark as started
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  await scheduleNext();
}
