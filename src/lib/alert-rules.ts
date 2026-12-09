import { clickhouse } from "@/lib/clickhouse";

export type Severity = "low" | "medium" | "high" | "critical";

export interface AlertRule {
  id: string;
  name: string;
  metric: string;
  operator: string;
  threshold: number;
  windowMin: number;
  severity: Severity;
  channels: string[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  lastFired: string | null;
  fireCount: number;
}

export interface AlertEvent {
  id: string;
  ruleId: string;
  ruleName: string;
  severity: Severity;
  metric: string;
  operator: string;
  threshold: number;
  value: string;
  rawValue: number;
  message: string;
  firedAt: string;
  resolvedAt: string | null;
  status: "active" | "resolved";
  delivery: Record<string, boolean>;
}

export const METRIC_LABEL: Record<string, string> = {
  "cost.budget": "Budget utilization",
  "cost.daily": "Daily spend",
  "cost.daily.dod": "Daily cost day-over-day",
  "cost.daily.wow": "Daily cost week-over-week",
  "cost.anomaly": "Cost anomaly",
  "latency.p95": "Latency p95",
  "error.rate": "Error rate",
  "metric.disk_util": "Disk utilization",
};

export const RULE_METRICS: Array<{ id: string; label: string; unit: string; defaultThreshold: number }> = [
  { id: "cost.budget", label: "Budget utilization", unit: "% of budget", defaultThreshold: 90 },
  { id: "cost.daily", label: "Daily spend", unit: "% above 30-day baseline", defaultThreshold: 30 },
  { id: "cost.daily.dod", label: "Daily cost (day-over-day)", unit: "% vs yesterday", defaultThreshold: 20 },
  { id: "cost.daily.wow", label: "Daily cost (week-over-week)", unit: "% vs 7-day avg", defaultThreshold: 25 },
  { id: "cost.anomaly", label: "Cost anomaly", unit: "anomalies in window", defaultThreshold: 1 },
  { id: "latency.p95", label: "Latency p95", unit: "ms", defaultThreshold: 500 },
  { id: "error.rate", label: "Error rate", unit: "% of calls", defaultThreshold: 2 },
  { id: "metric.disk_util", label: "Disk utilization", unit: "%", defaultThreshold: 85 },
];

export const OPERATORS = ["gt", "gte", "lt", "lte", "eq"];

interface AlertRuleRow {
  id: string;
  name: string;
  metric: string;
  operator: string;
  threshold: string | number;
  window_min: string | number;
  severity: string;
  channels: string;
  enabled: string | number;
  created_at: string;
  updated_at: string;
}

interface AlertEventRow {
  id: string;
  rule_id: string;
  rule_name: string;
  severity: string;
  metric: string;
  operator: string;
  threshold: string | number;
  value: string | number;
  message: string;
  status: string;
  channels: string;
  delivery: string;
  fired_at: string;
  resolved_at: string | null;
}

async function listRawRules(): Promise<AlertRuleRow[]> {
  try {
    const res = await clickhouse.query({
      query: "SELECT id, name, metric, operator, threshold, window_min, severity, channels, enabled, created_at, updated_at FROM eventscale.alert_rules FINAL ORDER BY created_at",
      format: "JSONEachRow",
    });
    return (await res.json()) as AlertRuleRow[];
  } catch (err) {
    console.error("[alerting] list failed:", err);
    return [];
  }
}

export async function listRules(): Promise<AlertRule[]> {
  const rows = await listRawRules();
  const stats = await ruleFiringStats();
  return rows.map((r) => {
    const enabled = Number(r.enabled) === 1;
    const stat = stats.get(r.id);
    return {
      id: r.id,
      name: r.name,
      metric: r.metric,
      operator: r.operator,
      threshold: Number(r.threshold),
      windowMin: Number(r.window_min),
      severity: (r.severity || "medium") as Severity,
      channels: parseChannels(r.channels),
      enabled,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      lastFired: stat?.lastFired || null,
      fireCount: stat?.fireCount || 0,
    };
  });
}

async function ruleFiringStats(): Promise<Map<string, { lastFired: string | null; fireCount: number }>> {
  try {
    const res = await clickhouse.query({
      query: `SELECT rule_id, max(fired_at) AS last_fired, count() AS cnt
        FROM eventscale.alert_events FINAL GROUP BY rule_id`,
      format: "JSONEachRow",
    });
    const rows = (await res.json()) as Array<{ rule_id: string; last_fired: string | null; cnt: string }>;
    const map = new Map<string, { lastFired: string | null; fireCount: number }>();
    for (const r of rows) map.set(r.rule_id, { lastFired: r.last_fired, fireCount: Number(r.cnt) || 0 });
    return map;
  } catch (err) {
    console.error("[alerting] firing stats failed:", err);
    return new Map();
  }
}

export async function upsertRule(input: {
  id?: string;
  name: string;
  metric: string;
  operator: string;
  threshold: number;
  windowMin?: number;
  severity?: Severity;
  channels?: string[];
  enabled?: boolean;
}): Promise<AlertRule> {
  const id = input.id || "r-" + Math.random().toString(36).slice(2, 10);
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  await clickhouse.command({
    query: `INSERT INTO eventscale.alert_rules (id, name, metric, operator, threshold, window_min, severity, channels, enabled, created_at, updated_at) VALUES
      ('${esc(id)}', '${esc(input.name)}', '${esc(input.metric)}', '${esc(input.operator)}', ${Number(input.threshold) || 0},
       ${input.windowMin || 15}, '${input.severity || "medium"}', '${esc(JSON.stringify(input.channels || ["slack"]))}', ${input.enabled === false ? 0 : 1}, '${now}', '${now}')`,
  });
  const rules = await listRules();
  return rules.find((r) => r.id === id) || rules[0];
}

export async function toggleRule(id: string, enabled: boolean): Promise<void> {
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  await clickhouse.command({
    query: `INSERT INTO eventscale.alert_rules
      (id, name, metric, operator, threshold, window_min, severity, channels, enabled, created_at, updated_at)
      SELECT id, name, metric, operator, threshold, window_min, severity, channels, ${enabled ? 1 : 0}, created_at, '${now}'
      FROM eventscale.alert_rules FINAL WHERE id = '${esc(id)}'`,
  });
}

export async function deleteRule(id: string): Promise<void> {
  await clickhouse.command({ query: `ALTER TABLE eventscale.alert_rules DELETE WHERE id = '${esc(id)}'` });
}

export async function alertHistory(limit = 500): Promise<AlertEvent[]> {
  try {
    const res = await clickhouse.query({
      query: `SELECT id, rule_id, rule_name, severity, metric, operator, threshold, value, message,
                     status, channels, delivery, fired_at, resolved_at
        FROM eventscale.alert_events FINAL
        ORDER BY fired_at DESC LIMIT ${Math.min(1000, Math.max(1, limit))}`,
      format: "JSONEachRow",
    });
    const rows = (await res.json()) as AlertEventRow[];
    return rows.map((r) => ({
      id: r.id,
      ruleId: r.rule_id,
      ruleName: r.rule_name,
      severity: (r.severity || "medium") as Severity,
      metric: r.metric,
      operator: r.operator,
      threshold: Number(r.threshold) || 0,
      value: r.metric === "latency.p95" ? fmtValue(r.value) : String(r.value),
      rawValue: Number(r.value) || 0,
      message: r.message,
      firedAt: r.fired_at,
      resolvedAt: r.resolved_at || null,
      status: (r.status === "resolved" ? "resolved" : "active") as AlertEvent["status"],
      delivery: parseDelivery(r.delivery),
    }));
  } catch (err) {
    console.error("[alerting] history failed:", err);
    return [];
  }
}

// Acknowledge/resolve an alert manually from the UI.
export async function resolveAlert(id: string): Promise<void> {
  await clickhouse.command({
    query: `INSERT INTO eventscale.alert_events
      (id, rule_id, rule_name, severity, metric, operator, threshold, value, message, status, channels, delivery, fired_at, resolved_at, created_at)
      SELECT id, rule_id, rule_name, severity, metric, operator, threshold, value, message, 'resolved', channels, delivery, fired_at, now(), now()
      FROM eventscale.alert_events FINAL WHERE id = '${esc(id)}'`,
  });
}

function fmtValue(v: unknown): string {
  const n = Number(v) || 0;
  return n >= 1000 ? (n / 1000).toFixed(2) + "s" : Math.round(n) + "ms";
}

function parseDelivery(s: string): Record<string, boolean> {
  try {
    const obj = JSON.parse(s || "{}");
    if (!obj || typeof obj !== "object") return {};
    const out: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(obj)) out[k] = v === true || v === "ok";
    return out;
  } catch {
    return {};
  }
}

function parseChannels(s: string): string[] {
  try {
    const arr = JSON.parse(s || "[]");
    return Array.isArray(arr) ? arr.map(String) : ["slack"];
  } catch {
    return ["slack"];
  }
}

function esc(s: string): string {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\u0000/g, "");
}
