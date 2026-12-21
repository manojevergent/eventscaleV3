import { clickhouse } from "@/lib/clickhouse";
import { seeded } from "@/lib/mock";

export const LOG_SERVICES = ["checkout-api", "orders-svc", "payments-gw", "auth-svc", "search-api", "inventory-svc"];
export const LOG_REGIONS = ["us-east-1", "eu-west-1", "ap-south-1"];
const CUSTOMERS = ["Acme Corp", "Globex", "Initech", "Umbrella", "Wayne Enterprises"];

const SERVICE_OPS: Record<string, string[]> = {
  "checkout-api": ["checkout", "cart", "payment"],
  "orders-svc": ["createOrder", "listOrders", "cancelOrder"],
  "payments-gw": ["charge", "refund", "webhook"],
  "auth-svc": ["login", "token", "refresh"],
  "search-api": ["search", "suggest", "index"],
  "inventory-svc": ["stock", "reserve", "ship"],
};

const INFO_MSGS = [
  "GET /v1/{op} 200 OK in {n}ms",
  "request completed for customer {c}",
  "cache hit for key {k}",
  "health check passed",
  "message acked from queue",
  "replica synced in {n}ms",
];
const WARN_MSGS = [
  "slow query detected ({n}ms)",
  "retrying upstream after timeout",
  "high queue depth ({n})",
  "cache miss ratio rising ({n}%)",
  "connection pool at {n}%",
  "partial response served",
];
const ERROR_MSGS = [
  "connection refused to {host}",
  "timeout calling {svc}",
  "5xx response for customer {c}",
  "exception in {op}: {e}",
  "upstream unavailable ({svc})",
  "deadline exceeded on {op}",
];
const DEBUG_MSGS = [
  "handling event {e}",
  "serializing payload of {n} bytes",
  "spawned worker {n}",
  "evaluating policy {p}",
  "deserialized message {e}",
];

async function countRows(): Promise<number> {
  try {
    const res = await clickhouse.query({ query: "SELECT count() AS c FROM eventscale.logs", format: "JSONEachRow" });
    const rows = (await res.json()) as Array<{ c: string }>;
    return Number(rows[0]?.c || 0);
  } catch {
    return 0;
  }
}

export async function ensureLogsSeeded(): Promise<void> {
  const { isMockEnabled } = await import("@/lib/mock-mode");
  if (!isMockEnabled()) return;
  try {
    if ((await countRows()) > 0) return;
    const values: string[] = [];
    const days = 7;
    const now = Date.now();
    for (const svc of LOG_SERVICES) {
      const ops = SERVICE_OPS[svc] || ["op"];
      for (let d = days - 1; d >= 0; d--) {
        for (let h = 23; h >= 0; h--) {
          const hourTs = now - (d * 24 + (23 - h)) * 3600000;
          const rnd = seeded("log:" + svc + ":" + Math.floor(hourTs / 3600000));
          const count = rnd.int(2, 9);
          for (let i = 0; i < count; i++) {
            const ts = hourTs + rnd.int(0, 3599) * 1000;
            const roll = rnd.float(0, 1);
            const level = roll < 0.08 ? "debug" : roll < 0.33 ? "warn" : roll < 0.45 ? "error" : "info";
            const op = rnd.pick(ops);
            const customer = rnd.pick(CUSTOMERS);
            const region = rnd.pick(LOG_REGIONS);
            const n = rnd.int(4, 2400);
            const msg = fillTemplate(rnd.pick(level === "info" ? INFO_MSGS : level === "warn" ? WARN_MSGS : level === "error" ? ERROR_MSGS : DEBUG_MSGS), {
              op,
              n,
              c: customer,
              k: rnd.pick(["user:" + n, "session:" + n, "catalog:" + n, "cart:" + n]),
              host: rnd.pick(["10.0." + rnd.int(1, 4) + "." + rnd.int(2, 254), "svc-" + rnd.int(1, 40) + ".internal"]),
              svc: rnd.pick(LOG_SERVICES),
              e: rnd.pick(["EAGAIN", "ECONNREFUSED", "ETIMEDOUT", "EFBIG", "ENOSPC"]),
              p: rnd.pick(["retry-backoff", "rate-limit", "auth-bypass"]),
            });
            const traceId = rnd.chance(0.45) ? "tr-" + seeded(svc + ":tr:" + ts).int(100000, 999999) + "-" + ts.toString(16).slice(-5) : "";
            const iso = new Date(ts).toISOString().slice(0, 19).replace("T", " ") + ".000000";
            const attrs = JSON.stringify({ requestId: "req-" + ts.toString(16), pid: rnd.int(1, 64) });
            values.push(`('${iso}000000', '${esc(svc)}', '${level}', '${esc(msg)}', '${esc(traceId)}', '${region}', '${esc(customer)}', '${esc(attrs)}')`);
          }
        }
      }
    }
    const chunk = 4000;
    for (let i = 0; i < values.length; i += chunk) {
      await clickhouse.command({
        query: `INSERT INTO eventscale.logs (timestamp, service, level, message, trace_id, region, customer, attributes) VALUES ${values.slice(i, i + chunk).join(", ")}`,
      });
    }
    console.log("[logs] seeded", values.length, "rows");
  } catch (err) {
    console.error("[logs] seed failed:", err);
  }
}

function fillTemplate(t: string, v: Record<string, unknown>): string {
  return t.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? "?"));
}

export interface LogFilters {
  service?: string;
  level?: string;
  query?: string;
  region?: string;
  customer?: string;
  limit?: number;
  offset?: number;
}

export interface LogRow {
  timestamp: string;
  service: string;
  level: string;
  message: string;
  trace_id: string;
  region: string;
  customer: string;
  attributes: string;
}

export async function listLogs(filters: LogFilters = {}): Promise<{
  rows: LogRow[];
  total: number;
  levels: Array<{ level: string; count: number }>;
  histogram: Array<{ hour: string; info: number; warn: number; error: number; debug: number }>;
}> {
  await ensureLogsSeeded();
  const where = buildWhere(filters);
  const limit = Math.min(500, filters.limit || 200);
  const offset = filters.offset || 0;

  let rows: LogRow[] = [];
  let total = 0;
  try {
    const res = await clickhouse.query({
      query: `SELECT toString(timestamp) AS timestamp, service, level, message, trace_id, region, customer, attributes
        FROM eventscale.logs WHERE ${where} ORDER BY timestamp DESC LIMIT ${limit} OFFSET ${offset}`,
      format: "JSONEachRow",
    });
    rows = (await res.json()) as LogRow[];

    const cnt = await clickhouse.query({
      query: `SELECT count() AS c FROM eventscale.logs WHERE ${where}`,
      format: "JSONEachRow",
    });
    total = Number(((await cnt.json()) as Array<{ c: string }>)[0]?.c || 0);
  } catch (err) {
    console.error("[logs] query failed:", err);
  }

  let levels: Array<{ level: string; count: number }> = [];
  let histogram: Array<{ hour: string; info: number; warn: number; error: number; debug: number }> = [];
  try {
    const lvl = await clickhouse.query({
      query: `SELECT level, count() AS c FROM eventscale.logs WHERE ${where} GROUP BY level`,
      format: "JSONEachRow",
    });
    levels = ((await lvl.json()) as Array<{ level: string; c: string }>).map((r) => ({ level: r.level, count: Number(r.c) }));

    const hist = await clickhouse.query({
      query: `SELECT toString(toStartOfHour(timestamp)) AS hour,
          countIf(level = 'info') AS info, countIf(level = 'warn') AS warn, countIf(level = 'error') AS error, countIf(level = 'debug') AS debug
        FROM eventscale.logs
        WHERE ${where} AND timestamp >= now() - INTERVAL 24 HOUR
        GROUP BY hour ORDER BY hour`,
      format: "JSONEachRow",
    });
    histogram = ((await hist.json()) as Array<{ hour: string; info: string; warn: string; error: string; debug: string }>).map((r) => ({
      hour: r.hour,
      info: Number(r.info),
      warn: Number(r.warn),
      error: Number(r.error),
      debug: Number(r.debug),
    }));
  } catch (err) {
    console.error("[logs] agg failed:", err);
  }

  return { rows, total, levels, histogram };
}

function buildWhere(f: LogFilters): string {
  const parts: string[] = ["1 = 1"];
  if (f.service) parts.push(`service = '${esc(f.service)}'`);
  if (f.level) parts.push(`level = '${esc(f.level)}'`);
  if (f.region) parts.push(`region = '${esc(f.region)}'`);
  if (f.customer) parts.push(`customer = '${esc(f.customer)}'`);
  if (f.query) {
    const q = esc(f.query).replace(/%/g, "\\%").replace(/_/g, "\\_");
    parts.push(`message ILIKE '%${q}%'`);
  }
  return parts.join(" AND ");
}

function esc(s: string): string {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\u0000/g, "");
}
