// Configurable retention: store desired windows in app_config and apply them
// to ClickHouse tables via ALTER TABLE ... MODIFY TTL. Mirrors the TTLs that
// init.sql sets so the installer and this module stay in sync.

import { chExec, chSelect } from "@/lib/clickhouse";
import { upsertAppConfig } from "@/lib/app-config";

export interface RetentionConfig {
  metricsDays: number; // newrelic_metrics
  costDays: number; // resource_cost (also event_cost_summary)
  assetsDays: number; // infra_assets
  logsDays: number; // logs
  tracesDays: number; // traces
}

export const DEFAULT_RETENTION: RetentionConfig = {
  metricsDays: 90,
  costDays: 730,
  assetsDays: 90,
  logsDays: 30,
  tracesDays: 30,
};

export const RETENTION_LABEL: Record<keyof RetentionConfig, string> = {
  metricsDays: "New Relic metrics",
  costDays: "Cost ledger",
  assetsDays: "Infrastructure assets",
  logsDays: "Logs",
  tracesDays: "Traces",
};

const CONFIG_KEYS: Record<keyof RetentionConfig, string> = {
  metricsDays: "retention_metrics_days",
  costDays: "retention_cost_days",
  assetsDays: "retention_assets_days",
  logsDays: "retention_logs_days",
  tracesDays: "retention_traces_days",
};

export async function getRetentionConfig(): Promise<RetentionConfig> {
  const cfg = { ...DEFAULT_RETENTION };
  try {
    const rows = await chSelect<{ key: string; value: string }>(
      `SELECT key, anyLast(value) AS value FROM eventscale.app_config WHERE key LIKE 'retention_%' GROUP BY key`
    );
    for (const r of rows) {
      const key = (Object.keys(CONFIG_KEYS) as (keyof RetentionConfig)[]).find((k) => CONFIG_KEYS[k] === r.key);
      if (key) cfg[key] = clampDays(Number(r.value));
    }
  } catch (err) {
    console.error("[retention] read failed, using defaults:", err);
  }
  return cfg;
}

// Apply a new retention policy: persists to app_config and runs
// ALTER TABLE ... MODIFY TTL on each table.
export async function applyRetentionConfig(cfg: RetentionConfig): Promise<{ applied: string[]; skipped: string[] }> {
  const applied: string[] = [];
  const skipped: string[] = [];

  const sets = [
    { key: "retention_metrics_days", days: cfg.metricsDays, table: "newrelic_metrics", col: "timestamp" },
    { key: "retention_cost_days", days: cfg.costDays, table: "resource_cost", col: "timestamp" },
    { key: "retention_assets_days", days: cfg.assetsDays, table: "infra_assets", col: "discovered_at" },
    { key: "retention_logs_days", days: cfg.logsDays, table: "logs", col: "timestamp" },
    { key: "retention_traces_days", days: cfg.tracesDays, table: "traces", col: "started_at" },
  ];

  for (const s of sets) {
    try {
      // Persist the setting first so a failed ALTER still remembers intent.
      await upsertAppConfig({ [s.key]: String(Math.max(1, s.days)) });
      await chExec(
        `ALTER TABLE eventscale.${s.table} MODIFY TTL ${s.col} + INTERVAL {days:UInt32} DAY`,
        { days: Math.max(1, s.days) }
      );
      applied.push(s.table);
    } catch (err) {
      console.error(`[retention] failed to apply TTL on ${s.table}:`, err);
      skipped.push(s.table);
    }
  }

  return { applied, skipped };
}

export function clampDays(n: number): number {
  if (!Number.isFinite(n)) return 90;
  return Math.min(3650, Math.max(1, Math.round(n)));
}
