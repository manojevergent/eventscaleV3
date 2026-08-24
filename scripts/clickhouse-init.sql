CREATE DATABASE IF NOT EXISTS eventscale;

USE eventscale;

CREATE TABLE IF NOT EXISTS newrelic_metrics (
    timestamp          DateTime('UTC'),
    entity_name        String DEFAULT '',
    customer_name      String,
    transaction_name   String,
    region             LowCardinality(String),
    api_type           Enum8('read' = 1, 'write' = 2),
    calls_per_minute   Float64,
    avg_duration_ms    Float64,
    error_count        UInt64
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(timestamp)
ORDER BY (customer_name, transaction_name, region, timestamp)
TTL timestamp + INTERVAL 90 DAY;

CREATE TABLE IF NOT EXISTS resource_cost (
    timestamp   DateTime('UTC'),
    resource_id String,
    account_id  String,
    region      LowCardinality(String),
    service     LowCardinality(String),
    cost_usd    Float64
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(timestamp)
ORDER BY (account_id, resource_id, timestamp)
TTL timestamp + INTERVAL 2 YEAR;

CREATE TABLE IF NOT EXISTS event_cost_summary (
    hour_bucket       DateTime('UTC'),
    event_id          String,
    customer_name     String,
    region            LowCardinality(String),
    incremental_cost  Float64,
    baseline_cost     Float64,
    actual_cost       Float64
)
ENGINE = SummingMergeTree
PARTITION BY toYYYYMM(hour_bucket)
ORDER BY (event_id, customer_name, hour_bucket)
TTL hour_bucket + INTERVAL 5 YEAR;

CREATE TABLE IF NOT EXISTS detected_events (
    event_id           String,
    source             String,           -- anomaly-detector | seeded
    event_type         String,           -- cost-anomaly | traffic-spike
    customer_name      String,
    region             LowCardinality(String),
    asset              String,
    services           String DEFAULT '[]',
    started_at         DateTime('UTC'),
    ended_at           Nullable(DateTime('UTC')),
    status             String,
    severity           String,
    summary            String,
    predicted_cost     Float64,
    baseline_cost      Float64,
    actual_cost        Float64,
    incremental_cost   Float64,
    delta_pct          Float64,
    traffic_baseline   Float64,
    traffic_peak       Float64,
    traffic_delta_pct  Float64,
    error_delta_pct    Float64,
    confidence         Float64,
    created_at         DateTime('UTC')
)
ENGINE = ReplacingMergeTree(created_at)
ORDER BY event_id;

CREATE TABLE IF NOT EXISTS event_cost_details (
    event_id          String,
    hour_bucket       DateTime('UTC'),
    customer_name     String,
    region            LowCardinality(String),
    asset             String DEFAULT '',
    service           LowCardinality(String) DEFAULT 'shared-infra',
    incremental_cost  Float64,
    baseline_cost     Float64,
    actual_cost       Float64
)
ENGINE = SummingMergeTree
PARTITION BY toYYYYMM(hour_bucket)
ORDER BY (event_id, service, hour_bucket)
TTL hour_bucket + INTERVAL 5 YEAR;

CREATE TABLE IF NOT EXISTS event_cost_tags (
    event_id     String,
    key          String,
    value        String,
    created_at   DateTime('UTC')
)
ENGINE = ReplacingMergeTree(created_at)
ORDER BY (event_id, key);

CREATE TABLE IF NOT EXISTS event_cost_forecast (
    id             String,
    event_id       String DEFAULT '',
    window_start   DateTime('UTC'),
    window_end     DateTime('UTC'),
    region         String,
    asset          String,
    event_type     String,
    day_of_week    String,
    hour           UInt8,
    predicted_cost Float64,
    confidence     Float64,
    recurrence     UInt32,
    generated_at   DateTime('UTC')
)
ENGINE = ReplacingMergeTree(generated_at)
ORDER BY id;

CREATE TABLE IF NOT EXISTS budget_impact (
    id            String,
    budget_id     String,
    budget_name   String,
    event_id      String,
    event_type    String,
    impact_cost   Float64,
    spend_before  Float64,
    spend_after   Float64,
    threshold_pct Float64,
    breached      UInt8,
    created_at    DateTime('UTC')
)
ENGINE = ReplacingMergeTree(created_at)
ORDER BY (budget_id, event_id);

CREATE TABLE IF NOT EXISTS cost_allocations (
    event_id     String,
    tag_key      String,
    tag_value    String,
    amount       Float64,
    created_at   DateTime('UTC')
)
ENGINE = SummingMergeTree
ORDER BY (event_id, tag_key, tag_value);

CREATE TABLE IF NOT EXISTS slo_event_cost (
    event_id          String,
    slo_id            String,
    slo_name          String,
    sli               String,
    scope             String,
    incremental_cost  Float64,
    duration_min      Float64,
    created_at        DateTime('UTC')
)
ENGINE = ReplacingMergeTree(created_at)
ORDER BY (event_id, slo_id);

CREATE TABLE IF NOT EXISTS google_calendar_events (
    id               String,
    calendar_id      String,
    summary          String,
    description      String,
    location         String DEFAULT '',
    starts_at        DateTime('UTC'),
    ends_at          DateTime('UTC'),
    region           String DEFAULT '',
    customer         String DEFAULT '',
    expected_traffic Float64 DEFAULT 0,
    expected_impact  Float64 DEFAULT 0,
    pre_buffer_hours  Float64 DEFAULT 2,
    post_buffer_hours Float64 DEFAULT 1,
    raw_ics          String DEFAULT '',
    imported_at      DateTime('UTC')
)
ENGINE = ReplacingMergeTree(imported_at)
PARTITION BY toYYYYMM(starts_at)
ORDER BY (calendar_id, id)
TTL starts_at + INTERVAL 2 YEAR;

CREATE TABLE IF NOT EXISTS audit_log (
    timestamp   DateTime('UTC'),
    actor       String DEFAULT '',
    role        String DEFAULT '',
    action      String,
    resource    String DEFAULT '',
    detail      String DEFAULT '',
    ip          String DEFAULT '',
    status      String DEFAULT 'ok'
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(timestamp)
ORDER BY (timestamp, actor)
TTL timestamp + INTERVAL 1 YEAR;

CREATE TABLE IF NOT EXISTS app_config (
    key   String,
    value String
)
ENGINE = MergeTree
ORDER BY key;

INSERT INTO app_config (key, value) VALUES
    ('retention_days', '90'),
    ('retention_years', '2'),
    ('retention_metrics_days', '90'),
    ('retention_cost_days', '730'),
    ('retention_assets_days', '90'),
    ('retention_logs_days', '30'),
    ('retention_traces_days', '30'),
    ('backup_enabled', 'true'),
    ('backup_interval_hours', '24'),
    ('newrelic_accounts', '[]'),
    ('smtp_host', ''),
    ('smtp_port', '587'),
    ('smtp_user', ''),
    ('smtp_pass', ''),
    ('smtp_from', '');

CREATE TABLE IF NOT EXISTS report_schedules (
    id            String,
    name          String,
    cadence       String,
    format        String,
    audience      String DEFAULT '',
    recipients    String DEFAULT '[]',
    section       String DEFAULT 'overview',
    period        String DEFAULT '7d',
    enabled       UInt8 DEFAULT 1,
    last_run_at   Nullable(DateTime('UTC')),
    last_status   String DEFAULT '',
    created_at    DateTime('UTC'),
    updated_at    DateTime('UTC')
)
ENGINE = ReplacingMergeTree(updated_at)
ORDER BY id;

CREATE TABLE IF NOT EXISTS email_outbox (
    id            String,
    schedule_id   String DEFAULT '',
    to_address    String,
    subject       String,
    body          String DEFAULT '',
    status        String DEFAULT 'queued',
    transport     String DEFAULT 'smtp',
    attempts      UInt8 DEFAULT 0,
    error         String DEFAULT '',
    sent_at       Nullable(DateTime('UTC')),
    created_at    DateTime('UTC')
)
ENGINE = MergeTree
ORDER BY created_at;

CREATE TABLE IF NOT EXISTS provider_accounts (
    id           String,
    provider     Enum8('aws' = 1, 'gcp' = 2, 'newrelic' = 3),
    name         String,
    config       String,
    enabled      UInt8 DEFAULT 1,
    status       String DEFAULT 'demo',
    last_sync_at Nullable(DateTime('UTC')),
    created_at   DateTime('UTC'),
    updated_at   DateTime('UTC')
)
ENGINE = ReplacingMergeTree(updated_at)
ORDER BY id;

CREATE TABLE IF NOT EXISTS users (
    id            String,
    name          String,
    password_hash String,
    role          String,
    label         String DEFAULT '',
    created_at    DateTime('UTC'),
    updated_at    DateTime('UTC')
)
ENGINE = ReplacingMergeTree(updated_at)
ORDER BY id;

CREATE TABLE IF NOT EXISTS infra_assets (
    id               String,
    account_id       String,
    provider         String,
    service          String,
    resource_id      String,
    region           String,
    name             String,
    resource_type    String,
    metadata         String DEFAULT '{}',
    est_monthly_cost Float64 DEFAULT 0,
    discovered_at    DateTime('UTC')
)
ENGINE = ReplacingMergeTree(discovered_at)
ORDER BY (account_id, provider, service, resource_id)
TTL discovered_at + INTERVAL 90 DAY;

CREATE TABLE IF NOT EXISTS capacity_inventory (
    instance_id     String,
    provider        String DEFAULT 'aws',
    region          String,
    instance_type   String,
    name            String,
    tier            String,
    engine          String DEFAULT '',
    cpu_util_pct    Float64 DEFAULT 0,
    state           String DEFAULT 'running',
    discovered_at   DateTime('UTC')
)
ENGINE = ReplacingMergeTree(discovered_at)
ORDER BY (instance_id, region)
TTL discovered_at + INTERVAL 90 DAY;

CREATE TABLE IF NOT EXISTS planner_templates (
    id         String,
    name       String,
    customer   String DEFAULT '',
    region     String DEFAULT '',
    engine     String DEFAULT 'tidb',
    config     String DEFAULT '{}',
    created_at DateTime('UTC'),
    updated_at DateTime('UTC')
)
ENGINE = ReplacingMergeTree(updated_at)
ORDER BY id;


CREATE MATERIALIZED VIEW IF NOT EXISTS newrelic_5min_read
ENGINE = AggregatingMergeTree
PARTITION BY toYYYYMM(ts)
ORDER BY (customer_name, transaction_name, region, ts)
AS
SELECT
    toStartOfFiveMinutes(timestamp) AS ts,
    customer_name,
    transaction_name,
    region,
    avg(calls_per_minute) AS avg_calls_per_minute,
    avg(avg_duration_ms)  AS avg_duration_ms,
    sum(error_count)      AS total_errors
FROM newrelic_metrics
WHERE api_type = 'read'
GROUP BY ts, customer_name, transaction_name, region;

CREATE TABLE IF NOT EXISTS budgets (
    id          String,
    name        String,
    scope       String,
    team        String DEFAULT '',
    amount      Float64,
    created_at  DateTime('UTC'),
    updated_at  DateTime('UTC')
)
ENGINE = ReplacingMergeTree(updated_at)
ORDER BY id;

CREATE TABLE IF NOT EXISTS alert_rules (
    id          String,
    name        String,
    metric      String,
    operator    String,
    threshold   Float64,
    window_min  UInt32 DEFAULT 15,
    severity    String,
    channels    String DEFAULT '[]',
    enabled     UInt8 DEFAULT 1,
    created_at  DateTime('UTC'),
    updated_at  DateTime('UTC')
)
ENGINE = ReplacingMergeTree(updated_at)
ORDER BY id;

CREATE TABLE IF NOT EXISTS alert_events (
    id           String,
    rule_id      String,
    rule_name    String,
    severity     String,
    metric       String,
    operator     String,
    threshold    Float64,
    value        Float64,
    message      String,
    status       String,          -- active | resolved
    channels     String DEFAULT '[]',
    delivery     String DEFAULT '{}',   -- per-channel delivery outcome: {"slack":"ok",...}
    fired_at     DateTime('UTC'),
    resolved_at  Nullable(DateTime('UTC')),
    created_at   DateTime('UTC')
)
ENGINE = ReplacingMergeTree(created_at)
ORDER BY id;

CREATE TABLE IF NOT EXISTS logs (
    timestamp   DateTime('UTC'),
    service     LowCardinality(String),
    level       LowCardinality(String),
    message     String,
    trace_id    String DEFAULT '',
    region      String DEFAULT '',
    customer    String DEFAULT '',
    attributes  String DEFAULT '{}'
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(timestamp)
ORDER BY (service, timestamp)
TTL timestamp + INTERVAL 30 DAY;

CREATE TABLE IF NOT EXISTS traces (
    trace_id    String,
    service     String,
    operation   String,
    duration_ms Float64,
    status      LowCardinality(String),
    started_at  DateTime('UTC'),
    region      String,
    customer    String,
    spans       UInt32 DEFAULT 0
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(started_at)
ORDER BY (service, started_at)
TTL started_at + INTERVAL 30 DAY;

CREATE TABLE IF NOT EXISTS spans (
    trace_id       String,
    span_id        String,
    parent_span_id String DEFAULT '',
    service        String,
    operation      String,
    duration_ms    Float64,
    started_at     DateTime64(6, 'UTC'),
    error          UInt8 DEFAULT 0
)
ENGINE = MergeTree
ORDER BY (trace_id, started_at);

CREATE TABLE IF NOT EXISTS invoices (
    id             String,
    customer_name  String,
    period         String,
    status         String,
    plan_fee       Float64,
    usage_fee      Float64,
    tax            Float64,
    total          Float64,
    currency       String DEFAULT 'USD',
    tax_rate       Float64 DEFAULT 0,
    usage_calls    UInt64 DEFAULT 0,
    overage_calls  UInt64 DEFAULT 0,
    included_calls UInt64 DEFAULT 0,
    due_date       DateTime('UTC'),
    issued_at      DateTime('UTC'),
    paid_at        Nullable(DateTime('UTC')),
    line_items     String DEFAULT '[]',
    updated_at     DateTime('UTC')
)
ENGINE = ReplacingMergeTree(updated_at)
ORDER BY id;

CREATE TABLE IF NOT EXISTS vendor_invoices (
    id          String,
    vendor      String,
    vendor_key  String,
    invoice_no  String,
    period      String,
    currency    String DEFAULT 'USD',
    subtotal    Float64 DEFAULT 0,
    tax         Float64 DEFAULT 0,
    total       Float64 DEFAULT 0,
    status      String DEFAULT 'pending',
    issued_at   DateTime('UTC'),
    due_date    Nullable(DateTime('UTC')),
    paid_at     Nullable(DateTime('UTC')),
    line_items  String DEFAULT '[]',
    source      String DEFAULT 'pdf',
    pdf_name    String DEFAULT '',
    created_at  DateTime('UTC'),
    updated_at  DateTime('UTC')
)
ENGINE = ReplacingMergeTree(updated_at)
ORDER BY id;

CREATE TABLE IF NOT EXISTS billing_config (
    key   String,
    value String
)
ENGINE = MergeTree
ORDER BY key;

INSERT INTO billing_config (key, value) VALUES
    ('default_currency', 'USD'),
    ('payment_terms_days', '30'),
    ('tax_inclusive', 'false'),
    ('late_fee_pct', '1.5'),
    ('dunning_enabled', 'true'),
    ('dunning_reminders', '[7,15,25]'),
    ('invoice_prefix', 'ESC-'),
    ('chargeback_enabled', 'true'),
    ('chargeback_rate', '1.0');


