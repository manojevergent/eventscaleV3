import { clickhouse } from "@/lib/clickhouse";

const STATEMENTS = [
  `ALTER TABLE eventscale.provider_accounts MODIFY COLUMN provider String`,
  // Security audit follow-up: reset tokens and outbound email bodies (which
  // can contain those same reset links) were retained forever. Purge both
  // well after any realistic use, not "never."
  `ALTER TABLE eventscale.password_resets MODIFY TTL expires_at + INTERVAL 7 DAY`,
  `ALTER TABLE eventscale.email_outbox MODIFY TTL created_at + INTERVAL 90 DAY`,
  `CREATE TABLE IF NOT EXISTS eventscale.focus_line_items (
      charge_period_start DateTime('UTC'),
      charge_period_end DateTime('UTC'),
      billed_cost Float64,
      effective_cost Float64,
      billing_currency LowCardinality(String),
      provider_name LowCardinality(String),
      service_name String,
      region String DEFAULT '',
      resource_id String DEFAULT '',
      sub_account_id String DEFAULT '',
      charge_category String DEFAULT '',
      tags String DEFAULT '{}',
      ingested_at DateTime('UTC')
    ) ENGINE = MergeTree
    PARTITION BY toYYYYMM(charge_period_start)
    ORDER BY (provider_name, service_name, charge_period_start)
    TTL charge_period_start + INTERVAL 3 YEAR`,
  `CREATE TABLE IF NOT EXISTS eventscale.customers (
      id String,
      name String,
      aliases String DEFAULT '[]',
      created_at DateTime('UTC')
    ) ENGINE = ReplacingMergeTree(created_at)
    ORDER BY id`,
  // One row per (asset, customer): shared ASGs serve several customers, and
  // `share` splits the asset's cost between them so per-customer spend sums
  // back to the real bill instead of multiplying it.
  `CREATE TABLE IF NOT EXISTS eventscale.customer_asset_links (
      asset_id String,
      customer_id String DEFAULT '',
      source LowCardinality(String),
      matched_on String DEFAULT '',
      share Float64 DEFAULT 1,
      unlinked UInt8 DEFAULT 0,
      updated_at DateTime('UTC')
    ) ENGINE = ReplacingMergeTree(updated_at)
    ORDER BY (asset_id, customer_id)`,
  `ALTER TABLE eventscale.customer_asset_links ADD COLUMN IF NOT EXISTS share Float64 DEFAULT 1`,
  `CREATE TABLE IF NOT EXISTS eventscale.invites (
      token String,
      email String,
      role String,
      invited_by String,
      expires_at DateTime('UTC'),
      accepted_at Nullable(DateTime('UTC')),
      created_at DateTime('UTC')
    ) ENGINE = ReplacingMergeTree(created_at)
    ORDER BY token`,
  `CREATE TABLE IF NOT EXISTS eventscale.password_resets (
      token String,
      user_name String,
      expires_at DateTime('UTC'),
      used_at Nullable(DateTime('UTC')),
      created_at DateTime('UTC')
    ) ENGINE = ReplacingMergeTree(created_at)
    ORDER BY token`,
  `CREATE TABLE IF NOT EXISTS eventscale.mfa_secrets (
      user_id String,
      secret String,
      enabled UInt8 DEFAULT 0,
      updated_at DateTime('UTC')
    ) ENGINE = ReplacingMergeTree(updated_at)
    ORDER BY user_id`,
  `CREATE TABLE IF NOT EXISTS eventscale.api_tokens (
      id String,
      name String,
      role String,
      token_hash String,
      created_by String,
      expires_at Nullable(DateTime('UTC')),
      revoked UInt8 DEFAULT 0,
      created_at DateTime('UTC')
    ) ENGINE = ReplacingMergeTree(created_at)
    ORDER BY id`,
  `CREATE TABLE IF NOT EXISTS eventscale.remediation_requests (
      id String,
      recommendation_id String,
      account_id String DEFAULT '',
      resource_id String,
      action String,
      status String,
      requested_by String,
      approved_by String DEFAULT '',
      detail String DEFAULT '',
      dry_run UInt8 DEFAULT 1,
      created_at DateTime('UTC'),
      updated_at DateTime('UTC')
    ) ENGINE = ReplacingMergeTree(updated_at)
    ORDER BY id`,
  `CREATE TABLE IF NOT EXISTS eventscale.commitments (
      id String,
      provider String,
      account_id String,
      kind String,
      coverage_pct Float64,
      utilized_pct Float64,
      hourly_commitment Float64 DEFAULT 0,
      on_demand_cost Float64 DEFAULT 0,
      expires_at Nullable(DateTime('UTC')),
      region String DEFAULT '',
      updated_at DateTime('UTC')
    ) ENGINE = ReplacingMergeTree(updated_at)
    ORDER BY id`,
  `CREATE TABLE IF NOT EXISTS eventscale.fx_rates (
      as_of Date,
      from_ccy LowCardinality(String),
      to_ccy LowCardinality(String),
      rate Float64
    ) ENGINE = ReplacingMergeTree
    ORDER BY (as_of, from_ccy, to_ccy)`,
  `CREATE TABLE IF NOT EXISTS eventscale.google_calendar_events (
      id String,
      calendar_id String,
      summary String,
      description String,
      location String DEFAULT '',
      starts_at DateTime('UTC'),
      ends_at DateTime('UTC'),
      region String DEFAULT '',
      customer String DEFAULT '',
      expected_traffic Float64 DEFAULT 0,
      expected_impact Float64 DEFAULT 0,
      pre_buffer_hours Float64 DEFAULT 2,
      post_buffer_hours Float64 DEFAULT 1,
      raw_ics String DEFAULT '',
      imported_at DateTime('UTC')
    ) ENGINE = ReplacingMergeTree(imported_at)
    PARTITION BY toYYYYMM(starts_at)
    ORDER BY (calendar_id, id)
    TTL starts_at + INTERVAL 2 YEAR`,
  `CREATE TABLE IF NOT EXISTS eventscale.backups (
      id String,
      created_at DateTime('UTC'),
      tables String,
      payload String,
      created_by String
    ) ENGINE = MergeTree
    ORDER BY (created_at, id)
    TTL created_at + INTERVAL 90 DAY`,
  `CREATE TABLE IF NOT EXISTS eventscale.commitment_recommendations (
      id String,
      account_id String,
      commitment_type LowCardinality(String),
      service String,
      payment_option String,
      term String,
      recommended_hourly_commitment Float64 DEFAULT 0,
      estimated_monthly_savings Float64 DEFAULT 0,
      estimated_savings_pct Float64 DEFAULT 0,
      upfront_cost Float64 DEFAULT 0,
      current_on_demand_spend Float64 DEFAULT 0,
      generated_at DateTime('UTC')
    ) ENGINE = ReplacingMergeTree(generated_at)
    ORDER BY id`,
  `CREATE TABLE IF NOT EXISTS eventscale.app_settings (
      key String,
      value String,
      updated_at DateTime('UTC') DEFAULT now()
    ) ENGINE = ReplacingMergeTree(updated_at)
    ORDER BY key`,
  `ALTER TABLE eventscale.google_calendar_events ADD COLUMN IF NOT EXISTS manual_baseline_daily_usd Nullable(Float64) DEFAULT NULL`,
];

// customer_asset_links was keyed on asset_id alone, which allowed only one
// customer per asset. Shared ASGs need one row per (asset, customer), and
// ClickHouse cannot add an existing column to a sorting key — so rebuild the
// table once. No-ops after the sorting key is already correct.
async function migrateLinksToCompositeKey(): Promise<void> {
  const res = await clickhouse.query({
    query: `SELECT sorting_key FROM system.tables WHERE database = 'eventscale' AND name = 'customer_asset_links'`,
    format: "JSONEachRow",
  });
  const rows = (await res.json()) as Array<{ sorting_key: string }>;
  if (!rows.length || rows[0].sorting_key.includes("customer_id")) return;

  await clickhouse.command({ query: `DROP TABLE IF EXISTS eventscale.customer_asset_links_v2` });
  await clickhouse.command({
    query: `CREATE TABLE eventscale.customer_asset_links_v2 (
        asset_id String,
        customer_id String DEFAULT '',
        source LowCardinality(String),
        matched_on String DEFAULT '',
        share Float64 DEFAULT 1,
        unlinked UInt8 DEFAULT 0,
        updated_at DateTime('UTC')
      ) ENGINE = ReplacingMergeTree(updated_at)
      ORDER BY (asset_id, customer_id)`,
  });
  await clickhouse.command({
    query: `INSERT INTO eventscale.customer_asset_links_v2
      SELECT asset_id, customer_id, source, matched_on, share, unlinked, updated_at
      FROM eventscale.customer_asset_links FINAL`,
  });
  await clickhouse.command({
    query: `EXCHANGE TABLES eventscale.customer_asset_links AND eventscale.customer_asset_links_v2`,
  });
  await clickhouse.command({ query: `DROP TABLE eventscale.customer_asset_links_v2` });
  console.log("[schema] customer_asset_links rebuilt with (asset_id, customer_id) key");
}

let ready: Promise<void> | null = null;

export async function ensureSchema(): Promise<void> {
  if (ready) return ready;
  ready = (async () => {
    for (const query of STATEMENTS) {
      try {
        await clickhouse.command({ query });
      } catch (err) {
        const msg = String(err);
        if (!/already exists|Cannot modify|NO_SUCH_COLUMN|UNKNOWN_TABLE/i.test(msg)) {
          console.warn("[schema]", msg.slice(0, 240));
        }
      }
    }
    try {
      await migrateLinksToCompositeKey();
    } catch (err) {
      console.warn("[schema] link key migration failed:", String(err).slice(0, 240));
    }
  })();
  return ready;
}
