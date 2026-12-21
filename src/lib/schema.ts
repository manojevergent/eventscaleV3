import { clickhouse } from "@/lib/clickhouse";

const STATEMENTS = [
  `ALTER TABLE eventscale.provider_accounts MODIFY COLUMN provider String`,
  `ALTER TABLE eventscale.google_calendar_events ADD COLUMN IF NOT EXISTS manual_baseline_daily_usd Nullable(Float64)`,
  `ALTER TABLE eventscale.google_calendar_events ADD COLUMN IF NOT EXISTS dedupe_of String DEFAULT ''`,
  `CREATE TABLE IF NOT EXISTS eventscale.planned_event_approvals (
      event_id String,
      status LowCardinality(String) DEFAULT 'pending',
      estimated_cost Float64 DEFAULT 0,
      approved_cost Float64 DEFAULT 0,
      requested_by String DEFAULT '',
      approved_by String DEFAULT '',
      note String DEFAULT '',
      updated_at DateTime('UTC')
    ) ENGINE = ReplacingMergeTree(updated_at)
    ORDER BY event_id`,
  `CREATE TABLE IF NOT EXISTS eventscale.planned_event_rules (
      id String,
      pattern String,
      match_type LowCardinality(String) DEFAULT 'contains',
      customer_id String,
      customer_name String,
      priority UInt32 DEFAULT 100,
      created_by String DEFAULT '',
      updated_at DateTime('UTC')
    ) ENGINE = ReplacingMergeTree(updated_at)
    ORDER BY id`,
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
  `CREATE TABLE IF NOT EXISTS eventscale.customer_asset_links (
      asset_id String,
      customer_id String DEFAULT '',
      source LowCardinality(String),
      matched_on String DEFAULT '',
      unlinked UInt8 DEFAULT 0,
      updated_at DateTime('UTC')
    ) ENGINE = ReplacingMergeTree(updated_at)
    ORDER BY asset_id`,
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
  `CREATE TABLE IF NOT EXISTS eventscale.calendar_event_customers (
      event_id String,
      customer_id String DEFAULT '',
      customer_name String DEFAULT '',
      source LowCardinality(String) DEFAULT 'manual',
      updated_at DateTime('UTC')
    ) ENGINE = ReplacingMergeTree(updated_at)
    ORDER BY event_id`,
];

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
  })();
  return ready;
}
