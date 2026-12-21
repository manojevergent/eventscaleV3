import { clickhouse } from "@/lib/clickhouse";
import { seeded } from "@/lib/mock";

export const TRACE_SERVICES = ["checkout-api", "orders-svc", "payments-gw", "auth-svc", "search-api", "inventory-svc"];
export const TRACE_REGIONS = ["us-east-1", "eu-west-1", "ap-south-1"];
const CUSTOMERS = ["Acme Corp", "Globex", "Initech", "Umbrella", "Wayne Enterprises"];

const OPS: Record<string, string[]> = {
  "checkout-api": ["POST /v1/checkout", "GET /v1/cart", "POST /v1/payments"],
  "orders-svc": ["POST /v1/orders", "GET /v1/orders", "DELETE /v1/orders/:id"],
  "payments-gw": ["POST /v1/charge", "POST /v1/refund", "POST /v1/webhook"],
  "auth-svc": ["POST /v1/login", "GET /v1/token", "POST /v1/refresh"],
  "search-api": ["GET /v1/search", "GET /v1/suggest", "POST /v1/index"],
  "inventory-svc": ["GET /v1/stock", "POST /v1/reserve", "POST /v1/ship"],
};

const DEPENDENCIES: Record<string, string[]> = {
  "checkout-api": ["orders-svc", "payments-gw"],
  "orders-svc": ["inventory-svc"],
  "payments-gw": [],
  "auth-svc": [],
  "search-api": ["inventory-svc"],
  "inventory-svc": [],
};

async function countRows(table: string): Promise<number> {
  try {
    const res = await clickhouse.query({ query: `SELECT count() AS c FROM eventscale.${table}`, format: "JSONEachRow" });
    const rows = (await res.json()) as Array<{ c: string }>;
    return Number(rows[0]?.c || 0);
  } catch {
    return 0;
  }
}

export async function ensureTracesSeeded(): Promise<void> {
  const { isMockEnabled } = await import("@/lib/mock-mode");
  if (!isMockEnabled()) return;
  try {
    if ((await countRows("traces")) > 0) return;
    const traceValues: string[] = [];
    const spanValues: string[] = [];
    const days = 7;
    const now = Date.now();

    let traceNum = 100000;
    for (const root of TRACE_SERVICES) {
      for (let d = days - 1; d >= 0; d--) {
        for (let h = 23; h >= 0; h--) {
          const hourTs = now - (d * 24 + (23 - h)) * 3600000;
          const rnd = seeded("trace:" + root + ":" + Math.floor(hourTs / 3600000));
          const count = rnd.int(2, 5);
          for (let i = 0; i < count; i++) {
            traceNum += 1;
            const startedAt = hourTs + rnd.int(0, 3599) * 1000;
            const traceId = "tr-" + traceNum.toString(36) + "-" + startedAt.toString(16).slice(-6);
            const customer = rnd.pick(CUSTOMERS);
            const region = rnd.pick(TRACE_REGIONS);
            const rootOp = rnd.pick(OPS[root]);
            const baseDur = rnd.float(80, 1800);

            interface SpanSpec {
              spanId: string;
              parent: string;
              service: string;
              operation: string;
              offset: number;
              duration: number;
              error: boolean;
            }
            const specs: SpanSpec[] = [];
            const offsetScale = rnd.float(0.25, 0.7);
            let cursor = 0;
            let hasError = false;

            const pushSpan = (service: string, operation: string, parent: string, dur: number, error: boolean) => {
              const spanId = traceId + "-" + specs.length;
              specs.push({ spanId, parent, service, operation, offset: cursor, duration: dur, error });
              if (error) hasError = true;
              cursor += dur;
            };

            pushSpan(root, rootOp, "", baseDur * (1 - offsetScale), rnd.chance(0.04));
            for (const dep of DEPENDENCIES[root] || []) {
              const dur = baseDur * rnd.float(0.3, 0.7);
              pushSpan(dep, rnd.pick(OPS[dep] || ["call"]), specs[0].spanId, dur, rnd.chance(0.05));
              for (const dep2 of DEPENDENCIES[dep] || []) {
                const dur2 = dur * rnd.float(0.4, 0.8);
                pushSpan(dep2, rnd.pick(OPS[dep2] || ["call"]), specs[specs.length - 1].spanId, dur2, rnd.chance(0.03));
              }
            }
            if (rnd.chance(0.5)) {
              const extra = rnd.pick(["cache-read", "db-query", "auth-check"]);
              pushSpan(root, extra, specs[0].spanId, rnd.float(5, 60), false);
            }

            const total = cursor;
            const status = hasError ? "error" : total > 1200 ? "slow" : "ok";
            const iso = new Date(startedAt).toISOString().slice(0, 19).replace("T", " ");
            traceValues.push(`('${traceId}', '${root}', '${esc(rootOp)}', ${total.toFixed(2)}, '${status}', '${iso}', '${region}', '${esc(customer)}', ${specs.length})`);
            for (const s of specs) {
              const ms = Math.floor((startedAt + s.offset) % 1000);
              const sIso = new Date(startedAt + s.offset).toISOString().slice(0, 19).replace("T", " ") + "." + String(ms).padStart(3, "0") + "000";
              spanValues.push(`('${traceId}', '${s.spanId}', '${s.parent}', '${s.service}', '${esc(s.operation)}', ${s.duration.toFixed(2)}, '${sIso}', ${s.error ? 1 : 0})`);
            }
          }
        }
      }
    }

    const chunk = 4000;
    for (let i = 0; i < traceValues.length; i += chunk) {
      await clickhouse.command({
        query: `INSERT INTO eventscale.traces (trace_id, service, operation, duration_ms, status, started_at, region, customer, spans) VALUES ${traceValues.slice(i, i + chunk).join(", ")}`,
      });
    }
    for (let i = 0; i < spanValues.length; i += chunk) {
      await clickhouse.command({
        query: `INSERT INTO eventscale.spans (trace_id, span_id, parent_span_id, service, operation, duration_ms, started_at, error) VALUES ${spanValues.slice(i, i + chunk).join(", ")}`,
      });
    }
    console.log("[traces] seeded", traceValues.length, "traces,", spanValues.length, "spans");
  } catch (err) {
    console.error("[traces] seed failed:", err);
  }
}

export interface TraceFilters {
  service?: string;
  status?: string;
  query?: string;
  customer?: string;
  minDuration?: number;
  limit?: number;
  offset?: number;
}

export interface TraceRow {
  trace_id: string;
  service: string;
  operation: string;
  duration_ms: number;
  status: string;
  started_at: string;
  region: string;
  customer: string;
  spans: number;
}

export async function listTraces(filters: TraceFilters = {}): Promise<{ rows: TraceRow[]; total: number }> {
  await ensureTracesSeeded();
  const parts: string[] = ["1 = 1"];
  if (filters.service) parts.push(`service = '${esc(filters.service)}'`);
  if (filters.status) parts.push(`status = '${esc(filters.status)}'`);
  if (filters.customer) parts.push(`customer = '${esc(filters.customer)}'`);
  if (filters.minDuration) parts.push(`duration_ms >= ${Number(filters.minDuration)}`);
  if (filters.query) parts.push(`operation ILIKE '%${esc(filters.query).replace(/%/g, "\\%").replace(/_/g, "\\_")}%'`);
  const where = parts.join(" AND ");
  const limit = Math.min(500, filters.limit || 100);
  const offset = filters.offset || 0;

  let rows: TraceRow[] = [];
  let total = 0;
  try {
    const res = await clickhouse.query({
      query: `SELECT trace_id, service, operation, duration_ms, status, toString(started_at) AS started_at, region, customer, spans
        FROM eventscale.traces WHERE ${where} ORDER BY started_at DESC LIMIT ${limit} OFFSET ${offset}`,
      format: "JSONEachRow",
    });
    rows = (await res.json()) as TraceRow[];
    const cnt = await clickhouse.query({ query: `SELECT count() AS c FROM eventscale.traces WHERE ${where}`, format: "JSONEachRow" });
    total = Number(((await cnt.json()) as Array<{ c: string }>)[0]?.c || 0);
  } catch (err) {
    console.error("[traces] query failed:", err);
  }
  return { rows, total };
}

export interface SpanRow {
  trace_id: string;
  span_id: string;
  parent_span_id: string;
  service: string;
  operation: string;
  duration_ms: number;
  started_at: string;
  error: number;
}

export async function getTraceDetail(traceId: string): Promise<{
  trace: TraceRow | null;
  spans: Array<SpanRow & { relativeStart: number; depth: number }>;
  totalCalls: number;
  errorCount: number;
}> {
  await ensureTracesSeeded();
  try {
    const t = await clickhouse.query({
      query: `SELECT trace_id, service, operation, duration_ms, status, toString(started_at) AS started_at, region, customer, spans
        FROM eventscale.traces WHERE trace_id = '${esc(traceId)}' LIMIT 1`,
      format: "JSONEachRow",
    });
    const trace = ((await t.json()) as TraceRow[])[0] || null;

    const s = await clickhouse.query({
      query: `SELECT trace_id, span_id, parent_span_id, service, operation, duration_ms, toString(started_at) AS started_at, error
        FROM eventscale.spans WHERE trace_id = '${esc(traceId)}' ORDER BY started_at`,
      format: "JSONEachRow",
    });
    const spans = (await s.json()) as SpanRow[];

    const minStart = spans.length ? Math.min(...spans.map((x) => new Date(x.started_at).getTime())) : 0;
    const depthMap = new Map<string, number>();
    const spanById = new Map(spans.map((sp) => [sp.span_id, sp]));
    const computeDepth = (spanId: string): number => {
      if (depthMap.has(spanId)) return depthMap.get(spanId)!;
      const sp = spanById.get(spanId);
      const d = sp?.parent_span_id ? computeDepth(sp.parent_span_id) + 1 : 0;
      depthMap.set(spanId, d);
      return d;
    };
    for (const sp of spans) computeDepth(sp.span_id);

    const enriched = spans.map((sp) => ({
      ...sp,
      relativeStart: Math.round((new Date(sp.started_at).getTime() - minStart) * 10) / 10,
      depth: depthMap.get(sp.span_id) || 0,
    }));

    return {
      trace,
      spans: enriched,
      totalCalls: spans.length,
      errorCount: spans.filter((x) => x.error).length,
    };
  } catch (err) {
    console.error("[traces] detail failed:", err);
    return { trace: null, spans: [], totalCalls: 0, errorCount: 0 };
  }
}

function esc(s: string): string {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\u0000/g, "");
}
