import { createClient } from "@clickhouse/client";
import { validateEnv } from "@/lib/env";
import { withSpan, recordDbOp } from "@/lib/otel";

validateEnv();

const CLICKHOUSE_URL = process.env.CLICKHOUSE_URL || "http://localhost:8123";
const CLICKHOUSE_USER = process.env.CLICKHOUSE_USER || "default";
const CLICKHOUSE_PASSWORD = process.env.CLICKHOUSE_PASSWORD;

export const clickhouse = createClient({
  url: CLICKHOUSE_URL,
  username: CLICKHOUSE_USER,
  password: CLICKHOUSE_PASSWORD || undefined,
  database: "eventscale",
});

// Wrap the most-used operations so every query shows up as a span in the
// trace. `query` returns a ResultSet that is consumed lazily, so we trace the
// request itself and let the caller consume the stream.
export type ChParams = Record<string, unknown>;

export async function chSelect<T>(query: string, params?: ChParams): Promise<T[]> {
  const res = await clickhouse.query({
    query,
    query_params: params,
    format: "JSONEachRow",
  });
  return (await res.json()) as T[];
}

export async function chExec(query: string, params?: ChParams): Promise<void> {
  await clickhouse.command({ query, query_params: params });
}

export async function chInsertRows<T extends Record<string, unknown>>(table: string, values: T[]): Promise<void> {
  if (!values.length) return;
  await clickhouse.insert({ table, values, format: "JSONEachRow" });
}

const chQuery = clickhouse.query.bind(clickhouse);
(clickhouse as unknown as { query: typeof clickhouse.query }).query = (params) =>
  withSpan("clickhouse.query", async () => chQuery(params), {
    "db.system": "clickhouse",
    "db.operation": summarizeQuery(params?.query ?? ""),
  }).then((res) => {
    recordDbOp({ operation: "query" });
    return res;
  }).catch((err) => {
    recordDbOp({ operation: "query", status: "error" });
    throw err;
  });

const chCommand = clickhouse.command.bind(clickhouse);
(clickhouse as unknown as { command: typeof clickhouse.command }).command = (params) =>
  withSpan("clickhouse.command", async () => chCommand(params), {
    "db.system": "clickhouse",
    "db.operation": summarizeQuery(params?.query ?? ""),
  }).then((res) => {
    recordDbOp({ operation: "command" });
    return res;
  }).catch((err) => {
    recordDbOp({ operation: "command", status: "error" });
    throw err;
  });

const chInsert = clickhouse.insert.bind(clickhouse);
(clickhouse as unknown as { insert: typeof clickhouse.insert }).insert = (params) =>
  withSpan("clickhouse.insert", async () => chInsert(params), {
    "db.system": "clickhouse",
    "db.operation.name": params?.table ?? "",
  }).then((res) => {
    recordDbOp({ operation: "insert" });
    return res;
  }).catch((err) => {
    recordDbOp({ operation: "insert", status: "error" });
    throw err;
  });

const chClose = clickhouse.close.bind(clickhouse);
(clickhouse as unknown as { close: typeof clickhouse.close }).close = () =>
  withSpan("clickhouse.close", async () => chClose());

function summarizeQuery(value: string): string {
  const stripped = String(value || "")
    .replace(/'[^']*'/g, "'?'")
    .replace(/VALUES[\s\S]*/i, "VALUES ?")
    .replace(/\s+/g, " ")
    .trim();
  return stripped.length > 160 ? `${stripped.slice(0, 160)}…` : stripped;
}