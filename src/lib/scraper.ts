import { getAccount, listAccounts, storeAssets, updateAccountStatus } from "@/lib/accounts";
import { scrapeAws, fetchAwsCostByServiceRegion } from "@/lib/providers/aws";
import { scrapeGcp } from "@/lib/providers/gcp";
import { scrapeAzure } from "@/lib/providers/azure";
import { listNrEntities } from "@/lib/providers/newrelic";
import { parseCustomerName } from "@/lib/name-parser";
import { chExec, chInsertRows, chSelect } from "@/lib/clickhouse";
import { seeded, hourlyResourceCost, MockAsset } from "@/lib/mock";
import { isMockEnabled } from "@/lib/mock-mode";
import { hourlyCostShape } from "@/lib/cost-shape";
import { invalidateEventAnalysisCache } from "@/lib/event-calendar";
import { invalidateAttributionCache } from "@/lib/attributed-cost";

export interface ScrapeSummary {
  accountId: string;
  provider: string;
  status: "connected" | "demo" | "error" | "cost-error";
  services: number;
  assets: number;
  estMonthlyCost: number;
  durationMs: number;
  error?: string;
  costError?: string;
}

export async function triggerScrape(accountId: string): Promise<ScrapeSummary> {
  const started = Date.now();
  const account = await getAccount(accountId, true);
  if (!account) throw new Error("Account not found: " + accountId);

  try {
    let assets: MockAsset[] = [];
    let status: ScrapeSummary["status"] = "connected";

    if (account.provider === "aws") {
      assets = await scrapeAws(account.config);
      status = account.config.demo ? "demo" : "connected";
    } else if (account.provider === "gcp") {
      assets = await scrapeGcp(account.config);
      status = account.config.demo ? "demo" : "connected";
    } else if (account.provider === "azure") {
      assets = await scrapeAzure(account.config);
      status = account.config.demo ? "demo" : "connected";
    } else {
      const entities = await listNrEntities(account.config);
      assets = entities.map((e) => ({
        service: "New Relic",
        resourceId: e.id,
        region: e.region,
        name: e.name,
        resourceType: e.entityType,
        metadata: { language: e.language, apdex: e.apdex, throughput: e.throughput },
        estMonthlyCost: 0,
      }));
      status = account.config.demo ? "demo" : "connected";
    }

    await storeAssets(account.id, account.provider, assets);
    try {
      const { applyAutoLinks } = await import("@/lib/customer-assets");
      await applyAutoLinks();
    } catch (err) {
      console.warn("[scraper] customer auto-link skipped:", err);
    }
    const estMonthlyCost = assets.reduce((a, x) => a + (x.estMonthlyCost || 0), 0);
    const nowIso = new Date().toISOString();
    await updateAccountStatus(account.id, status, nowIso);

    // Populate the cost ledger from AWS Cost Explorer (real data).
    let costError: string | undefined;
    if (account.provider === "aws") {
      costError = await ingestAwsCostHistory(account);
      if (costError) {
        // Downgrade the account status so the UI badge turns red — asset scrape
        // may have silently returned 0 results for the same expired credential.
        await updateAccountStatus(account.id, "cost-error", nowIso);
        console.warn("[scraper] cost ingest failed for", account.id, ":", costError);
      }
    }

    // Invalidate cost-attribution and event-analysis caches so the next
    // request computes fresh figures from the updated asset/cost data.
    invalidateAttributionCache();
    invalidateEventAnalysisCache();

    return {
      accountId: account.id,
      provider: account.provider,
      status: costError ? "cost-error" : status,
      services: new Set(assets.map((a) => a.service)).size,
      assets: assets.length,
      estMonthlyCost: Math.round(estMonthlyCost * 100) / 100,
      durationMs: Date.now() - started,
      costError,
    };
  } catch (err) {
    await updateAccountStatus(account.id, "error");
    return {
      accountId: account.id,
      provider: account.provider,
      status: "error",
      services: 0,
      assets: 0,
      estMonthlyCost: 0,
      durationMs: Date.now() - started,
      error: String(err),
    };
  }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }
  const n = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: n }, () => worker()));
  return out;
}

export async function scrapeAll(): Promise<ScrapeSummary[]> {
  const accounts = await listAccounts(true);
  return mapLimit(accounts, 3, async (acc) => {
    try {
      return await triggerScrape(acc.id);
    } catch (err) {
      return { accountId: acc.id, provider: acc.provider, status: "error", services: 0, assets: 0, estMonthlyCost: 0, durationMs: 0, error: String(err) };
    }
  });
}

// Ingest real daily cost per service+region from AWS Cost Explorer into the
// resource_cost ledger (replaces the retired mock seeding).
//
// Cost Explorer only reports at DAILY granularity, so each day's total is spread
// across its 24 hours using the measured request-volume shape. The spread is
// normalised to sum to 1 per day, which means the ledger still totals exactly
// what AWS billed — it just carries a realistic intra-day profile, so hourly
// windows, hourly chart buckets and (day-of-week, hour) baselines all become
// meaningful instead of collapsing onto midnight.
// Returns an error message string if ingest failed, undefined on success.
export async function ingestAwsCostHistory(account: { id: string; provider: string; config: Record<string, unknown> }, days = 90): Promise<string | undefined> {
  if (account.provider !== "aws") return;
  try {
    const rows = await fetchAwsCostByServiceRegion(account.config as Parameters<typeof fetchAwsCostByServiceRegion>[0], days);
    if (!rows.length) return "Cost Explorer returned no data — check IAM ce:GetCostAndUsage permission and that credentials are not expired";

    const dates = rows.map((r) => r.date).sort();
    const minDate = dates[0];
    const maxDate = dates[dates.length - 1];

    if (minDate && maxDate) {
      // Wait for the mutation so the replacement hourly rows cannot collide with
      // the daily rows being removed.
      await chExec(
        `ALTER TABLE eventscale.resource_cost DELETE WHERE account_id = {accountId:String} AND timestamp >= {minTs:String} AND timestamp <= {maxTs:String}
         SETTINGS mutations_sync = 2`,
        { accountId: account.id, minTs: minDate + " 00:00:00", maxTs: maxDate + " 23:59:59" }
      );
    }

    const shapeByDate = new Map<string, number[]>();
    const batch: Array<Record<string, unknown>> = [];
    for (const r of rows) {
      const date = r.date.includes(" ") ? r.date.slice(0, 10) : r.date;
      let weights = shapeByDate.get(date);
      if (!weights) {
        weights = await hourlyCostShape(date);
        shapeByDate.set(date, weights);
      }
      const amount = Number(r.amount) || 0;
      const region = r.region || "global";
      const resourceId = "ce:" + r.service;
      for (let h = 0; h < 24; h++) {
        const cost = amount * weights[h];
        // Credits (Savings Plan / discount lines) are negative and must be
        // spread too — dropping them would overstate the bill.
        if (cost === 0) continue;
        batch.push({
          timestamp: `${date} ${String(h).padStart(2, "0")}:00:00`,
          resource_id: resourceId,
          account_id: account.id,
          region,
          service: r.service,
          cost_usd: Number(cost.toFixed(9)),
        });
      }
    }
    const chunk = 5000;
    for (let i = 0; i < batch.length; i += chunk) {
      await chInsertRows("eventscale.resource_cost", batch.slice(i, i + chunk));
    }
    console.log("[scraper] cost ledger persistently ingested", batch.length, "hourly rows for", account.id, `(${minDate} to ${maxDate})`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[scraper] cost ledger ingest failed:", msg);
    return msg;
  }
}

// Convert daily-at-midnight ledger rows into hourly rows.
//
// Ledgers written before the hourly ingest existed hold one row per
// (service, region, day) stamped `00:00:00`, which made any intra-day window
// read as zero. This rewrites those rows in place, spreading each day's total
// by the measured traffic shape. Daily totals are preserved exactly, so nothing
// that reconciles against the monthly bill moves.
export async function backfillHourlyLedger(): Promise<{ dailyRows: number; hourlyRows: number }> {
  try {
    const daily = await chSelect<{
      account_id: string;
      service: string;
      region: string;
      d: string;
      amount: string;
    }>(
      `SELECT account_id, service, region, toDate(timestamp) AS d, sum(cost_usd) AS amount
       FROM eventscale.resource_cost
       WHERE toHour(timestamp) = 0
       GROUP BY account_id, service, region, d
       ORDER BY d`
    );

    if (!daily.length) return { dailyRows: 0, hourlyRows: 0 };

    const dates = daily.map((r) => r.d).sort();
    const minDate = dates[0];
    const maxDate = dates[dates.length - 1];

    await chExec(
      `ALTER TABLE eventscale.resource_cost DELETE WHERE toHour(timestamp) = 0
         AND timestamp >= {minTs:String} AND timestamp <= {maxTs:String}
       SETTINGS mutations_sync = 2`,
      { minTs: minDate + " 00:00:00", maxTs: maxDate + " 23:59:59" }
    );

    const shapeByDate = new Map<string, number[]>();
    const batch: Array<Record<string, unknown>> = [];
    for (const r of daily) {
      const date = String(r.d).slice(0, 10);
      let weights = shapeByDate.get(date);
      if (!weights) {
        weights = await hourlyCostShape(date);
        shapeByDate.set(date, weights);
      }
      const amount = Number(r.amount) || 0;
      for (let h = 0; h < 24; h++) {
        const cost = amount * weights[h];
        if (cost === 0) continue;
        batch.push({
          timestamp: `${date} ${String(h).padStart(2, "0")}:00:00`,
          resource_id: "ce:" + r.service,
          account_id: r.account_id,
          region: r.region,
          service: r.service,
          cost_usd: Number(cost.toFixed(9)),
        });
      }
    }

    const chunk = 5000;
    for (let i = 0; i < batch.length; i += chunk) {
      await chInsertRows("eventscale.resource_cost", batch.slice(i, i + chunk));
    }

    console.log("[scraper] hourly ledger backfill:", daily.length, "daily rows ->", batch.length, "hourly rows");
    return { dailyRows: daily.length, hourlyRows: batch.length };
  } catch (err) {
    console.error("[scraper] hourly ledger backfill failed:", err);
    return { dailyRows: 0, hourlyRows: 0 };
  }
}

// Seed hourly per-resource cost into resource_cost. Backfills to the full
// horizon (90 days): if the account's existing ledger is missing the oldest
// buckets, prior rows are removed and regenerated deterministically.
async function seedResourceCostHistory(account: { id: string; provider: string; config: Record<string, unknown> }): Promise<void> {
  if (!isMockEnabled()) return;
  if (account.provider === "newrelic") return;
  try {
    const days = 14;
    const horizonStart = Math.floor((Date.now() - days * 86400000) / 3600000) * 3600000;
    const rows = await chSelect<{ c: string }>(
      `SELECT count() AS c FROM eventscale.resource_cost WHERE account_id = {accountId:String}`,
      { accountId: account.id }
    );
    if (Number(rows[0]?.c) > 0) {
      const range = await chSelect<{ lo: string }>(
        `SELECT min(timestamp) AS lo FROM eventscale.resource_cost WHERE account_id = {accountId:String}`,
        { accountId: account.id }
      );
      const loMs = range[0]?.lo ? new Date(range[0].lo.replace(" ", "T") + "Z").getTime() : 0;
      if (loMs && loMs <= horizonStart) return;
    }

    const assets = await chSelect<{ resource_id: string; service: string; region: string; est_monthly_cost: string }>(
      `SELECT resource_id, service, region, est_monthly_cost FROM eventscale.infra_assets FINAL WHERE account_id = {accountId:String} LIMIT 40`,
      { accountId: account.id }
    );
    if (assets.length === 0) return;

    await chExec(`ALTER TABLE eventscale.resource_cost DELETE WHERE account_id = {accountId:String}`, { accountId: account.id });

    const hours = days * 24;
    const now = Math.floor(Date.now() / 3600000);
    const totalEst = assets.reduce((a, x) => a + Math.max(1, Number(x.est_monthly_cost) || 1), 0);
    const accountDaily = seeded(account.id + ":base").float(1800, 4600) * 0.955;
    const batch: Array<Record<string, unknown>> = [];
    for (const a of assets) {
      const monthly = Math.max(1, Number(a.est_monthly_cost) || 1);
      const dailyAvg = accountDaily * (monthly / totalEst);
      for (let h = hours - 1; h >= 0; h--) {
        const idx = now - h;
        const cost = hourlyResourceCost(account.id + ":" + a.resource_id, idx, dailyAvg);
        if (cost <= 0) continue;
        batch.push({
          timestamp: new Date(idx * 3600000).toISOString().slice(0, 19).replace("T", " "),
          resource_id: a.resource_id,
          account_id: account.id,
          region: a.region,
          service: a.service,
          cost_usd: Number(cost.toFixed(6)),
        });
      }
    }
    const chunk = 2000;
    for (let i = 0; i < batch.length; i += chunk) {
      await chInsertRows("eventscale.resource_cost", batch.slice(i, i + chunk));
    }
  } catch (err) {
    console.error("[scraper] seed cost history failed:", err);
  }
}

// Seed New Relic-style metrics into newrelic_metrics once (idempotent).
export async function seedMetricHistory(): Promise<void> {
  if (!isMockEnabled()) return;
  try {
    const countRows = await chSelect<{ c: string }>("SELECT count() AS c FROM eventscale.newrelic_metrics");
    if (Number(countRows[0]?.c) > 0) return;

    const rawEntities = [
      "Sony/streaming-api",
      "Dazn/live-match-auth",
      "Astro/ott-billing",
      "SimpleTv/subscriber-event",
      "GLOBAL-IE/payments",
      "NBA/game-pass-stream",
    ];
    const customers = rawEntities.map((raw) => parseCustomerName(raw)).filter(Boolean);
    const txns = ["checkout", "catalog", "search"];
    const regions = ["us-east-1", "eu-west-1"];
    const days = 7;
    const stepMin = 5;
    const steps = (days * 1440) / stepMin;
    const now = Date.now();
    const batch: Array<Record<string, unknown>> = [];
    rawEntities.forEach((entity, ci) => {
      const cust = customers[ci];
      for (const txn of txns) {
        for (let s = steps - 1; s >= 0; s--) {
          const ts = new Date(now - s * stepMin * 60000);
          const rnd = seeded(entity + ":" + txn + ":" + Math.floor(ts.getTime() / 3600000));
          const hourOfDay = ts.getUTCHours();
          const bus = hourOfDay >= 8 && hourOfDay <= 21 ? 1 : 0.45;
          const region = regions[s % regions.length];
          const apiType = txn === "catalog" || txn === "search" ? "read" : "write";
          batch.push({
            timestamp: ts.toISOString().slice(0, 19).replace("T", " "),
            entity_name: entity,
            customer_name: cust,
            transaction_name: txn,
            region,
            api_type: apiType,
            calls_per_minute: Number((rnd.float(40, 900) * bus + 5).toFixed(2)),
            avg_duration_ms: Number((rnd.float(25, 600) * (1 + (0.3 * Math.abs(Math.sin(ts.getUTCDay())) / 1.3))).toFixed(2)),
            error_count: rnd.chance(0.06) ? rnd.int(1, 18) : 0,
          });
        }
      }
    });
    const chunk = 2000;
    for (let i = 0; i < batch.length; i += chunk) {
      await chInsertRows("eventscale.newrelic_metrics", batch.slice(i, i + chunk));
    }
  } catch (err) {
    console.error("[scraper] seed metric history failed:", err);
  }
}

export async function runInitialSeed(): Promise<void> {
  if (!isMockEnabled()) return;
  try {
    await seedMetricHistory();
    const accounts = await listAccounts(true);
    for (const acc of accounts) {
      await seedResourceCostHistory(acc);
    }
  } catch (err) {
    console.error("[scraper] initial seed failed:", err);
  }
}
