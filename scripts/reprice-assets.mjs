// Re-price discovered assets that still carry the old flat placeholder rates.
//
//   usage: node scripts/reprice-assets.mjs [--dry]
//
// The previous AWS/GCP scrapers stamped every asset of a service with one
// hard-coded rate times a flat 730 hours, so a t3.micro and an r8g.16xlarge
// both landed at $36.50/month. This rewrites est_monthly_cost as the instance
// type's real on-demand rate times the true hour count of the current calendar
// month (672/696/720/744). Only rows still holding a placeholder value are
// touched, so anything already priced from real billing data is left alone.

import { readFileSync } from "node:fs";
import { hourlyRateFor, hoursInMonth } from "../src/lib/instance-catalog.ts";

const DRY = process.argv.includes("--dry");

const env = Object.fromEntries(
  readFileSync(new URL("../.env.local", import.meta.url), "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.trimStart().startsWith("#") && l.includes("="))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()])
);
const CH = env.CLICKHOUSE_URL || "http://localhost:8123";
const AUTH = "Basic " + Buffer.from(`${env.CLICKHOUSE_USER || "default"}:${env.CLICKHOUSE_PASSWORD || ""}`).toString("base64");

async function ch(query, { json = false } = {}) {
  const res = await fetch(CH, {
    method: "POST",
    headers: { Authorization: AUTH, "Content-Type": "text/plain" },
    body: json ? query + " FORMAT JSONEachRow" : query,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(text.slice(0, 400));
  if (!json) return text;
  return text.trim() ? text.trim().split("\n").map((l) => JSON.parse(l)) : [];
}

const HOURS = hoursInMonth();

// The old scrapers' flat rates, as $/hour. A row sitting exactly on rate*730
// is a placeholder that was never priced from real data.
const PLACEHOLDER_RATE = {
  AmazonEC2: 0.05,
  AmazonS3: 0.05,
  AmazonRDS: 0.1,
  AWSLambda: 0.02,
  AmazonDynamoDB: 0.1,
  AmazonECS: 0.05,
  AmazonElasticLoadBalancing: 0.03,
  AmazonCloudWatch: 0.002,
  AmazonRoute53: 0.02,
  AmazonSNS: 0.005,
  "Compute Engine": 0.05,
  "Cloud Storage": 0.03,
  "Cloud SQL": 0.12,
};
const STOPPED_RATE = 0.001;

function isPlaceholder(service, cost) {
  const rate = PLACEHOLDER_RATE[service];
  if (rate == null) return false;
  return Math.abs(cost - rate * 730) < 0.01 || Math.abs(cost - STOPPED_RATE * 730) < 0.01;
}

const assets = await ch(
  `SELECT id, service, resource_type, est_monthly_cost, metadata FROM eventscale.infra_assets FINAL`,
  { json: true }
);

const updates = [];
const byService = {};
let stopped = 0;
let unknownType = 0;

for (const a of assets) {
  const cost = Number(a.est_monthly_cost) || 0;
  if (!isPlaceholder(a.service, cost)) continue;

  let meta = {};
  try {
    meta = typeof a.metadata === "string" ? JSON.parse(a.metadata || "{}") : a.metadata || {};
  } catch {}

  let rate;
  if (Math.abs(cost - STOPPED_RATE * 730) < 0.01 || meta.state === "stopped") {
    // Stopped instances bill for attached storage only, not compute.
    rate = STOPPED_RATE;
    stopped++;
  } else if (a.service === "AmazonEC2" || a.service === "AmazonRDS") {
    const looked = hourlyRateFor(a.resource_type || "");
    if (looked == null) {
      unknownType++;
      rate = PLACEHOLDER_RATE[a.service];
    } else {
      rate = looked * (meta.multi_az ? 2 : 1);
    }
  } else {
    // Non-instance services keep their per-hour assumption; only the flat 730
    // becomes the month's real hour count.
    rate = PLACEHOLDER_RATE[a.service];
  }

  const next = Math.round(rate * HOURS * 100) / 100;
  if (Math.abs(next - cost) < 0.01) continue;
  updates.push({ id: a.id, from: cost, to: next });
  const b = (byService[a.service] ||= { n: 0, from: 0, to: 0 });
  b.n++;
  b.from += cost;
  b.to += next;
}

console.log(`month hours: ${HOURS} (was a flat 730)`);
console.log(`assets: ${assets.length} total, ${updates.length} still on placeholder rates`);
console.log(`  ${stopped} stopped instances, ${unknownType} instance types with no catalog rate (left on service default)`);
for (const [svc, b] of Object.entries(byService).sort((x, y) => y[1].to - x[1].to)) {
  console.log(`  ${svc.padEnd(28)} ${String(b.n).padStart(5)} assets  $${b.from.toFixed(2)} -> $${b.to.toFixed(2)}`);
}
const totalFrom = Object.values(byService).reduce((s, b) => s + b.from, 0);
const totalTo = Object.values(byService).reduce((s, b) => s + b.to, 0);
console.log(`fleet monthly: $${totalFrom.toFixed(2)} -> $${totalTo.toFixed(2)}`);

if (DRY || !updates.length) {
  console.log(DRY ? "(dry run, nothing written)" : "nothing to do");
  process.exit(0);
}

// ClickHouse mutations are heavy; one ALTER per distinct price, not per asset.
const byPrice = new Map();
for (const u of updates) {
  const bucket = byPrice.get(u.to);
  if (bucket) bucket.push(u.id);
  else byPrice.set(u.to, [u.id]);
}
for (const [price, ids] of byPrice) {
  for (let i = 0; i < ids.length; i += 2000) {
    const list = ids.slice(i, i + 2000).map((id) => `'${String(id).replace(/'/g, "\\'")}'`).join(",");
    await ch(`ALTER TABLE eventscale.infra_assets UPDATE est_monthly_cost = ${price} WHERE id IN (${list})`);
  }
}
console.log(`wrote ${updates.length} price corrections across ${byPrice.size} distinct rates`);

// Verify: no EC2 instance should still sit on the one-size-fits-all $36.50.
await ch(`SELECT 1`); // let mutations settle
const [check] = await ch(
  `SELECT countIf(abs(est_monthly_cost - 36.5) < 0.01) AS flat, count() AS total,
          countDistinct(round(est_monthly_cost, 2)) AS distinct_prices
   FROM eventscale.infra_assets FINAL WHERE service = 'AmazonEC2'`,
  { json: true }
);
console.log(`EC2: ${check.total} assets, ${check.distinct_prices} distinct prices, ${check.flat} still at $36.50`);
