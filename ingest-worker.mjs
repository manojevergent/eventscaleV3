// EventScale standalone ingest worker.
//
// Drains the "eventscale-ingest" BullMQ queue into ClickHouse. Runs outside
// Next.js so it can be scaled independently (or run via `npm run worker`).
//   usage: node ingest-worker.mjs
// Reads the same env vars as the app; loads .env.local when present.

import { Worker } from "bullmq";
import { readFileSync, existsSync } from "node:fs";
import { createClient } from "@clickhouse/client";

// --- .env.local loader (Node 20.6+ has --env-file; keep this portable) ------
const ENV_PATH = new URL(".env.local", import.meta.url);
if (existsSync(ENV_PATH)) {
  for (const line of readFileSync(ENV_PATH, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^"(.*)"$/, "$1");
  }
}

const REDIS_HOST = process.env.REDIS_HOST || "localhost";
const REDIS_PORT = Number(process.env.REDIS_PORT || 6379);
const REDIS_PASSWORD = process.env.REDIS_PASSWORD || undefined;
const REDIS_TLS = process.env.REDIS_TLS === "true";
const CH_URL = process.env.CLICKHOUSE_URL || "http://localhost:8123";
const CH_USER = process.env.CLICKHOUSE_USER || "default";
const CH_PASSWORD = process.env.CLICKHOUSE_PASSWORD;

const clickhouse = createClient({
  url: CH_URL,
  username: CH_USER,
  password: CH_PASSWORD || undefined,
  database: "eventscale",
});

const CHUNK = 5000;
const esc = (s) => String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\u0000/g, "");

async function insertCostRows(rows) {
  if (!rows?.length) return;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK);
    const values = slice
      .map((r) => {
        const ts = r.timestamp || new Date().toISOString().slice(0, 19).replace("T", " ");
        return `('${esc(ts)}', '${esc(r.resourceId)}', '${esc(r.accountId)}', '${esc(r.region)}', '${esc(r.service)}', ${Number(r.costUsd).toFixed(6)})`;
      })
      .join(", ");
    await clickhouse.command({
      query: `INSERT INTO eventscale.resource_cost (timestamp, resource_id, account_id, region, service, cost_usd) VALUES ${values}`,
    });
  }
}

const worker = new Worker(
  "eventscale-ingest",
  async (job) => {
    if (job.name === "cost-rows") {
      await insertCostRows(job.data.rows);
    }
    return { ok: true, rows: job.data.rows?.length ?? 0 };
  },
  {
    connection: { host: REDIS_HOST, port: REDIS_PORT, password: REDIS_PASSWORD, connectTimeout: 3000, maxRetriesPerRequest: null, ...(REDIS_TLS ? { tls: {} } : {}) },
    concurrency: 4,
    removeOnComplete: { count: 100 },
    removeOnFail: { count: 500 },
  }
);

worker.on("completed", (job) => {
  console.log(`[worker] job ${job.id} (${job.name}) completed — ${job.returnvalue?.rows ?? 0} rows`);
});
worker.on("failed", (job, err) => {
  console.error(`[worker] job ${job?.id} failed:`, err.message);
});
worker.on("error", (err) => {
  console.error("[worker] error:", err.message);
});

console.log(`[worker] listening on redis://${REDIS_HOST}:${REDIS_PORT} queue=eventscale-ingest -> ${CH_URL}`);
