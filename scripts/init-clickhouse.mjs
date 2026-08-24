// Applies scripts/clickhouse-init.sql to a ClickHouse server over its HTTP
// interface. The HTTP endpoint rejects multi-statement requests and the
// docker-entrypoint-initdb.d mount path is not portable across CI providers,
// so we split the file on ';' and POST each statement separately.
//
//   usage: node scripts/init-clickhouse.mjs [sql-file]
// Env: CLICKHOUSE_URL (default http://clickhouse:8123),
//      CLICKHOUSE_USER (default "default"), CLICKHOUSE_PASSWORD (default "")

import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";

const sqlFile = process.argv[2] || join(process.cwd(), "scripts", "clickhouse-init.sql");
const url = (process.env.CLICKHOUSE_URL || "http://clickhouse:8123").replace(/\/$/, "");
const user = process.env.CLICKHOUSE_USER || "default";
const password = process.env.CLICKHOUSE_PASSWORD || "";

if (!existsSync(sqlFile)) {
  console.error(`init-clickhouse: file not found: ${sqlFile}`);
  process.exit(1);
}

function splitStatements(sql) {
  return sql
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map((s) => s + ";");
}

async function post(query, useDb) {
  const dbArg = useDb ? `${url.includes("?") ? "&" : "?"}database=eventscale` : "";
  const res = await fetch(`${url}/${dbArg}`, {
    method: "POST",
    body: query,
    headers: {
      authorization: "Basic " + Buffer.from(`${user}:${password}`).toString("base64"),
    },
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${body.trim().slice(0, 300)}`);
  return body;
}

async function waitReady(retries = 12, delayMs = 5000) {
  for (let i = 1; i <= retries; i++) {
    try {
      await post("SELECT 1", false);
      return;
    } catch (err) {
      if (i === retries) throw new Error(`clickhouse not ready after ${retries} tries: ${err.message}`);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}

const sql = await readFile(sqlFile, "utf8");
const statements = splitStatements(sql);

await waitReady();

let failures = 0;
for (const stmt of statements) {
  const isCreateDb = /^\s*CREATE\s+DATABASE/i.test(stmt);
  try {
    await post(stmt, !isCreateDb);
  } catch (err) {
    failures++;
    console.error(`init-clickhouse: statement failed (${err.message}):\n  ${stmt.slice(0, 120)}`);
  }
}

console.log(`init-clickhouse: applied ${statements.length - failures}/${statements.length} statements`);
if (failures) process.exit(1);
