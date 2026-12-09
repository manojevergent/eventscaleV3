// Alert evaluation engine. Loads the enabled rules, computes each rule's metric
// against the live ClickHouse ledgers over the rule's window, fires when the
// operator+threshold is breached (deduped while the rule still has an active
// event), resolves when the value drops back, and delivers via the configured
// channels (slack webhook / email), recording each outcome on the persisted
// alert event.

import { clickhouse } from "@/lib/clickhouse";
import { seeded } from "@/lib/mock";
import { decryptConfig } from "@/lib/crypto";
import { readSmtpConfigFromStore, sendEmail, type SmtpConfig } from "@/lib/email";
import { listRules, type AlertRule } from "@/lib/alert-rules";
import { isSsrfSafeUrl } from "@/lib/ssrf";
import { getFleetDodPct, getFleetWowPct } from "@/lib/daily-cost-summary";

export interface AlertEvaluationResult {
  evaluated: number;
  fired: number;
  resolved: number;
  delivered: number;
  deliveredChannels: Record<string, number>;
  failedChannels: Record<string, number>;
  byMetric: Array<{ metric: string; count: number }>;
}

interface EvalResult {
  value: number;
  formatted: string;
  source: "real" | "seeded";
  detail: string;
}

interface DeliveryOutcome {
  ok: Record<string, boolean>;
  okCount: number;
}

// ---- table bootstrap (idempotent; also lives in clickhouse/init.sql) ----

export async function ensureAlertTables(): Promise<void> {
  await clickhouse.command({
    query: `CREATE TABLE IF NOT EXISTS eventscale.alert_events (
      id String, rule_id String, rule_name String, severity String, metric String,
      operator String, threshold Float64, value Float64, message String, status String,
      channels String DEFAULT '[]', delivery String DEFAULT '{}',
      fired_at DateTime('UTC'), resolved_at Nullable(DateTime('UTC')), created_at DateTime('UTC')
    ) ENGINE = ReplacingMergeTree(created_at) ORDER BY id`,
  });
}

// ---- metric evaluators ----

const EVALUATORS: Record<string, (rule: AlertRule) => Promise<EvalResult>> = {
  "cost.budget": evaluateCostBudget,
  "cost.daily": evaluateCostDaily,
  "cost.daily.dod": evaluateCostDailyDod,
  "cost.daily.wow": evaluateCostDailyWow,
  "cost.anomaly": evaluateCostAnomaly,
  "latency.p95": evaluateLatencyP95,
  "error.rate": evaluateErrorRate,
  "metric.disk_util": evaluateDiskUtil,
};

async function evaluateMetric(rule: AlertRule): Promise<EvalResult> {
  const fn = EVALUATORS[rule.metric];
  if (!fn) {
    return { value: 0, formatted: "n/a", source: "seeded", detail: `Unsupported metric ${rule.metric}` };
  }
  return fn(rule);
}

async function evaluateCostBudget(): Promise<EvalResult> {
  const mtd = await queryNumber(
    "SELECT round(sum(cost_usd), 2) AS v FROM eventscale.resource_cost WHERE toYYYYMM(timestamp) = toYYYYMM(now())"
  );
  const budgets = await query<{ id: string; name: string; amount: string | number }>(`SELECT id, name, amount FROM eventscale.budgets FINAL WHERE amount > 0`);
  if (!budgets.length) {
    return { value: 0, formatted: "0%", source: "real", detail: "No budgets configured" };
  }
  let best = budgets[0];
  let bestPct = 0;
  for (const b of budgets) {
    const pct = (mtd / Number(b.amount)) * 100;
    if (pct > bestPct) {
      bestPct = pct;
      best = b;
    }
  }
  return {
    value: round1(bestPct),
    formatted: round1(bestPct) + "%",
    source: "real",
    detail: `${best.name}: $${fmtNum(mtd)} MTD against a $${fmtNum(Number(best.amount))} budget`,
  };
}

async function evaluateCostDaily(rule: AlertRule): Promise<EvalResult> {
  const rows = await query<{ d: string; c: string | number }>(`
    SELECT toDate(timestamp) AS d, round(sum(cost_usd), 2) AS c
    FROM eventscale.resource_cost
    WHERE timestamp >= now() - INTERVAL 31 DAY
    GROUP BY d ORDER BY d
  `);
  if (rows.length < 7) {
    return { value: 0, formatted: "0%", source: "real", detail: "Insufficient cost history for daily baseline" };
  }
  const today = Number(rows[rows.length - 1].c) || 0;
  const baseline = rows.slice(0, -1).reduce((a, r) => a + Number(r.c), 0) / (rows.length - 1);
  const deltaPct = baseline > 0 ? ((today - baseline) / baseline) * 100 : 0;
  return {
    value: round1(deltaPct),
    formatted: (deltaPct >= 0 ? "+" : "") + round1(deltaPct) + "%",
    source: "real",
    detail: `${rule.name}: today $${fmtNum(today)} vs a $${fmtNum(baseline)}/day 30-day baseline`,
  };
}

async function evaluateCostAnomaly(rule: AlertRule): Promise<EvalResult> {
  const row = await evaluateWindowed(
    "eventscale.detected_events",
    "started_at",
    rule.windowMin,
    "count() AS n"
  );
  const n = Number(row.n) || 0;
  return {
    value: n,
    formatted: String(n),
    source: "real",
    detail: `${n} detected cost anomalies in the last ${rule.windowMin}m`,
  };
}

async function evaluateLatencyP95(rule: AlertRule): Promise<EvalResult> {
  const row = await evaluateWindowed(
    "eventscale.newrelic_metrics",
    "timestamp",
    rule.windowMin,
    "round(quantile(0.95)(avg_duration_ms), 1) AS p95"
  );
  const p95 = Number(row.p95) || 0;
  return {
    value: p95,
    formatted: p95 >= 1000 ? (p95 / 1000).toFixed(2) + "s" : Math.round(p95) + "ms",
    source: "real",
    detail: `p95 latency ${p95 >= 1000 ? (p95 / 1000).toFixed(2) + "s" : Math.round(p95) + "ms"} over the last ${rule.windowMin}m`,
  };
}

async function evaluateErrorRate(rule: AlertRule): Promise<EvalResult> {
  const row = await evaluateWindowed(
    "eventscale.newrelic_metrics",
    "timestamp",
    rule.windowMin,
    "sum(error_count) AS errs, sum(calls_per_minute) AS calls"
  );
  const errs = Number(row.errs) || 0;
  const calls = Number(row.calls) || 0;
  const rate = calls > 0 ? (errs / calls) * 100 : 0;
  return {
    value: round2(rate),
    formatted: round2(rate) + "%",
    source: "real",
    detail: `${fmtNum(errs)} errors across ${fmtNum(calls)} calls over the last ${rule.windowMin}m`,
  };
}

// Evaluate an aggregate over the rule's window, falling back to the most recent
// available data when the exact window is empty (demo data isn't streamed
// continuously), so rules still evaluate against real values.
async function evaluateWindowed(table: string, tsCol: string, windowMin: number, selectSql: string): Promise<Record<string, unknown>> {
  const w = Math.max(1, windowMin);
  const rows = await query<Record<string, unknown>>(`SELECT ${selectSql} FROM ${table} WHERE ${tsCol} >= now() - INTERVAL ${w} MINUTE`);
  if (rows.length && Object.values(rows[0]).some((v) => Number(v) > 0)) return rows[0];
  const latest = await queryNumber(`SELECT toUnixTimestamp(max(${tsCol})) AS v FROM ${table}`);
  if (latest <= 0) return rows[0] || {};
  const rows2 = await query<Record<string, unknown>>(`SELECT ${selectSql} FROM ${table} WHERE ${tsCol} >= fromUnixTimestamp(${latest}) - INTERVAL ${w} MINUTE`);
  return rows2[0] || {};
}

async function evaluateCostDailyDod(_rule: AlertRule): Promise<EvalResult> {
  const pct = await getFleetDodPct();
  return {
    value: round1(pct),
    formatted: (pct >= 0 ? "+" : "") + round1(pct) + "%",
    source: "real",
    detail: `Daily cost changed ${round1(pct)}% day-over-day`,
  };
}

async function evaluateCostDailyWow(_rule: AlertRule): Promise<EvalResult> {
  const pct = await getFleetWowPct();
  return {
    value: round1(pct),
    formatted: (pct >= 0 ? "+" : "") + round1(pct) + "%",
    source: "real",
    detail: `Daily cost changed ${round1(pct)}% vs 7-day average`,
  };
}

// No real disk-utilization ledger exists, so this evaluator reports no data
// (mock/demo generation is permanently disabled).
async function evaluateDiskUtil(rule: AlertRule): Promise<EvalResult> {
  const { isMockEnabled } = await import("@/lib/mock-mode");
  if (!isMockEnabled()) {
    return { value: 0, formatted: "n/a", source: "real", detail: "No disk-utilization ledger available for this environment." };
  }
  const v = round1(seeded(rule.id + ":disk").float(35, 97));
  return {
    value: v,
    formatted: v + "%",
    source: "seeded",
    detail: `Fleet disk utilization (seeded demo value) over the last ${rule.windowMin}m`,
  };
}

// ---- evaluation + firing ----

export async function runAlertEvaluation(): Promise<AlertEvaluationResult> {
  await ensureAlertTables();
  const rules = (await listRules()).filter((r) => r.enabled);
  const active = await activeEventByRule();

  let fired = 0;
  let resolved = 0;
  let delivered = 0;
  const deliveredChannels: Record<string, number> = {};
  const failedChannels: Record<string, number> = {};
  const byMetric: Record<string, number> = {};

  for (const rule of rules) {
    byMetric[rule.metric] = (byMetric[rule.metric] || 0) + 1;
    const res = await evaluateMetric(rule);
    const breached = compare(rule.operator, res.value, rule.threshold);

    if (breached) {
      if (active.has(rule.id)) continue; // already firing — dedupe until resolved
      const delivery = await deliver(rule, res);
      await createAlertEvent(rule, res, delivery);
      fired += 1;
      delivered += delivery.okCount;
      for (const [ch, ok] of Object.entries(delivery.ok)) {
        if (ok) deliveredChannels[ch] = (deliveredChannels[ch] || 0) + 1;
        else failedChannels[ch] = (failedChannels[ch] || 0) + 1;
      }
    } else if (active.has(rule.id)) {
      await resolveAlertEvent(active.get(rule.id)!);
      resolved += 1;
    }
  }

  return {
    evaluated: rules.length,
    fired,
    resolved,
    delivered,
    deliveredChannels,
    failedChannels,
    byMetric: Object.entries(byMetric).map(([metric, count]) => ({ metric, count })),
  };
}

// Current active event per rule (ReplacingMergeTree FINAL collapses resolved
// rows that reuse the same id).
async function activeEventByRule(): Promise<Map<string, string>> {
  const rows = await query<{ rule_id: string; id: string }>(
    `SELECT rule_id, id FROM eventscale.alert_events FINAL WHERE status = 'active'`
  );
  const map = new Map<string, string>();
  for (const r of rows) map.set(r.rule_id, r.id);
  return map;
}

async function createAlertEvent(rule: AlertRule, res: EvalResult, delivery: DeliveryOutcome): Promise<void> {
  const id = "alrt-" + Math.random().toString(36).slice(2, 10) + "-" + Date.now();
  const now = chNow();
  const message = `${rule.name} — ${res.detail}`;
  await clickhouse.command({
    query: `INSERT INTO eventscale.alert_events
      (id, rule_id, rule_name, severity, metric, operator, threshold, value, message, status, channels, delivery, fired_at, resolved_at, created_at)
      VALUES ('${esc(id)}', '${esc(rule.id)}', '${esc(rule.name)}', '${esc(rule.severity)}', '${esc(rule.metric)}',
              '${esc(rule.operator)}', ${Number(rule.threshold) || 0}, ${res.value}, '${esc(message)}', 'active',
              '${esc(JSON.stringify(rule.channels || []))}', '${esc(JSON.stringify(delivery.ok))}', '${now}', NULL, '${now}')`,
  });
}

export async function resolveAlertEvent(id: string): Promise<void> {
  await clickhouse.command({
    query: `INSERT INTO eventscale.alert_events
      (id, rule_id, rule_name, severity, metric, operator, threshold, value, message, status, channels, delivery, fired_at, resolved_at, created_at)
      SELECT id, rule_id, rule_name, severity, metric, operator, threshold, value, message, 'resolved', channels, delivery, fired_at, now(), now()
      FROM eventscale.alert_events FINAL WHERE id = '${esc(id)}'`,
  });
}

// ---- delivery ----

const CHANNEL_NAME: Record<string, string> = {
  slack: "Slack",
  email: "Email",
  pagerduty: "PagerDuty",
};

async function deliver(rule: AlertRule, res: EvalResult): Promise<DeliveryOutcome> {
  const ok: Record<string, boolean> = {};
  for (const ch of rule.channels || []) {
    if (ch === "slack") ok.slack = await deliverSlack(rule, res);
    else if (ch === "email") ok.email = await deliverEmail(rule, res);
    else if (ch === "pagerduty") ok.pagerduty = await deliverPagerDuty(rule, res);
    else ok[ch] = false;
  }
  return { ok, okCount: Object.values(ok).filter(Boolean).length };
}

interface IntegrationConfig {
  webhook_url?: string;
  to?: string;
  routing_key?: string;
}

async function integrationConfig(id: string): Promise<IntegrationConfig | null> {
  const rows = await query<{ config: string }>(
    `SELECT config FROM eventscale.provider_accounts FINAL
     WHERE provider = 'integration:${esc(id)}' AND enabled = 1 LIMIT 1`
  );
  if (!rows.length) return null;
  try {
    return JSON.parse(decryptConfig(rows[0].config || "{}"));
  } catch {
    return null;
  }
}

async function deliverSlack(rule: AlertRule, res: EvalResult): Promise<boolean> {
  const cfg = await integrationConfig("slack");
  if (!cfg?.webhook_url) return false;
  const text = `${emoji(rule.severity)} *[${rule.severity.toUpperCase()}] ${rule.name}*\n${res.detail}\nObserved: ${res.formatted} (threshold ${rule.operator} ${rule.threshold}) over ${rule.windowMin}m window`;
  return post(cfg.webhook_url, { text, mrkdwn: true });
}

async function deliverEmail(rule: AlertRule, res: EvalResult): Promise<boolean> {
  const cfg = await integrationConfig("email");
  if (!cfg?.to) return false;
  const smtp = await readSmtpConfigFromStore();
  if (!smtp.host) return false;
  const to = String(cfg.to).split(",").map((s) => s.trim()).filter(Boolean).join(", ");
  if (!to) return false;
  const body = [
    `[${rule.severity.toUpperCase()}] ${rule.name}`,
    "",
    res.detail,
    `Observed: ${res.formatted} (threshold ${rule.operator} ${rule.threshold}) over ${rule.windowMin}m window.`,
    "",
    `Severity: ${rule.severity} | Metric: ${rule.metric}`,
  ].join("\n");
  const out = await sendEmail(
    { to, subject: `[${rule.severity.toUpperCase()}] ${rule.name} — ${res.formatted}`, body },
    smtp as SmtpConfig
  );
  return out.sent;
}

async function deliverPagerDuty(rule: AlertRule, res: EvalResult): Promise<boolean> {
  const cfg = await integrationConfig("pagerduty");
  const routingKey = cfg?.routing_key as string | undefined;
  if (!routingKey) return false;
  const body = {
    routing_key: routingKey,
    event_action: "trigger",
    payload: {
      summary: `[${rule.severity}] ${rule.name}: ${res.formatted}`,
      severity: rule.severity === "critical" ? "critical" : "warning",
      source: "eventscale",
      custom_details: { detail: res.detail, metric: rule.metric },
    },
  };
  try {
    const r = await fetch("https://events.pagerduty.com/v2/enqueue", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return r.ok;
  } catch {
    return false;
  }
}

// ---- helpers ----

async function query<T>(q: string): Promise<T[]> {
  try {
    const res = await clickhouse.query({ query: q, format: "JSONEachRow" });
    return (await res.json()) as T[];
  } catch (err) {
    console.error("[alert-engine] query failed:", err);
    return [];
  }
}

async function queryNumber(q: string): Promise<number> {
  const rows = await query<{ v: string | number }>(q);
  return Number(rows?.[0]?.v) || 0;
}

async function post(url: string, body: unknown): Promise<boolean> {
  try {
    const safe = await isSsrfSafeUrl(url);
    if (!safe.ok) {
      console.warn("[alert-engine] blocked unsafe delivery URL:", safe.reason);
      return false;
    }
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    return res.ok;
  } catch (err) {
    console.error("[alert-engine] delivery to", url, "failed:", err);
    return false;
  }
}

function compare(op: string, value: number, threshold: number): boolean {
  switch (op) {
    case "gt":
      return value > threshold;
    case "gte":
      return value >= threshold;
    case "lt":
      return value < threshold;
    case "lte":
      return value <= threshold;
    case "eq":
      return Math.abs(value - threshold) < 1e-9;
    default:
      return false;
  }
}

function emoji(severity: string): string {
  switch (severity) {
    case "critical":
      return "🔴";
    case "high":
      return "🟠";
    case "medium":
      return "🟡";
    default:
      return "🔵";
  }
}

function fmtNum(n: number): string {
  if (n >= 1000000) return (n / 1000000).toFixed(1) + "M";
  if (n >= 1000) return Math.round(n / 1000) + "k";
  return String(Math.round(n));
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function chNow(): string {
  return new Date().toISOString().slice(0, 19).replace("T", " ");
}

function esc(s: string): string {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\u0000/g, "");
}
