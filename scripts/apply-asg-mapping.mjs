// Apply the authoritative ASG -> customer sheet to customer_asset_links.
//
//   usage: node scripts/apply-asg-mapping.mjs [--dry]
//
// Rebuilds the link table on the (asset_id, customer_id) key if needed, creates
// any customer named in the sheet that is missing from the roster, then links
// every matching asset to all of its customers with share = 1/N so a shared
// ASG's cost splits instead of being counted once per customer.

import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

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

const esc = (s) => String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
const nowSql = () => new Date().toISOString().slice(0, 19).replace("T", " ");

// --- 1. schema: composite key + share column -------------------------------
const [tbl] = await ch(
  `SELECT sorting_key FROM system.tables WHERE database='eventscale' AND name='customer_asset_links'`,
  { json: true }
);
if (!tbl) throw new Error("eventscale.customer_asset_links not found");

await ch(`ALTER TABLE eventscale.customer_asset_links ADD COLUMN IF NOT EXISTS share Float64 DEFAULT 1`);

if (!tbl.sorting_key.includes("customer_id")) {
  if (DRY) {
    console.log("would rebuild customer_asset_links with key (asset_id, customer_id)");
  } else {
    await ch(`DROP TABLE IF EXISTS eventscale.customer_asset_links_v2`);
    await ch(`CREATE TABLE eventscale.customer_asset_links_v2 (
        asset_id String, customer_id String DEFAULT '', source LowCardinality(String),
        matched_on String DEFAULT '', share Float64 DEFAULT 1, unlinked UInt8 DEFAULT 0,
        updated_at DateTime('UTC')
      ) ENGINE = ReplacingMergeTree(updated_at) ORDER BY (asset_id, customer_id)`);
    await ch(`INSERT INTO eventscale.customer_asset_links_v2
      SELECT asset_id, customer_id, source, matched_on, share, unlinked, updated_at
      FROM eventscale.customer_asset_links FINAL`);
    await ch(`EXCHANGE TABLES eventscale.customer_asset_links AND eventscale.customer_asset_links_v2`);
    await ch(`DROP TABLE eventscale.customer_asset_links_v2`);
    console.log("rebuilt customer_asset_links with key (asset_id, customer_id)");
  }
} else {
  console.log("customer_asset_links already keyed on (asset_id, customer_id)");
}

// --- 2. resolve every customer in the sheet --------------------------------
const mapSrc = readFileSync(new URL("../src/lib/asg-customer-map.ts", import.meta.url), "utf8");
const body = mapSrc.slice(mapSrc.indexOf("ASG_CUSTOMER_MAP"), mapSrc.indexOf("export const ASG_UNASSIGNED"));
const ASG_MAP = {};
for (const m of body.matchAll(/^\s+"?([A-Za-z0-9_.-]+)"?:\s*\[([^\]]*)\],/gm)) {
  ASG_MAP[m[1].toLowerCase()] = m[2].match(/"([^"]+)"/g).map((q) => q.slice(1, -1));
}
const KEYS = Object.keys(ASG_MAP).sort((a, b) => b.length - a.length);
console.log(`sheet: ${KEYS.length} ASGs, ${new Set(Object.values(ASG_MAP).flat()).size} distinct customers`);

const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, "");
const roster = await ch(`SELECT id, name, aliases FROM eventscale.customers FINAL WHERE name != ''`, { json: true });
const index = new Map();
for (const c of roster) {
  index.set(norm(c.name), c);
  try {
    for (const a of JSON.parse(c.aliases || "[]")) index.set(norm(a), c);
  } catch {}
}

const custByKey = new Map();
const created = [];
for (const key of new Set(Object.values(ASG_MAP).flat())) {
  const hit = index.get(norm(key));
  if (hit) {
    custByKey.set(key, hit);
    continue;
  }
  const name = key
    .split("_")
    .map((w) => (w.length <= 3 ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
    .join(" ");
  const rec = { id: randomUUID(), name, aliases: JSON.stringify([key.toLowerCase(), norm(key)]) };
  created.push(rec);
  index.set(norm(key), rec);
  custByKey.set(key, rec);
}
if (created.length && !DRY) {
  const rows = created.map((c) => `('${esc(c.id)}','${esc(c.name)}','${esc(c.aliases)}','${nowSql()}')`).join(",");
  await ch(`INSERT INTO eventscale.customers (id, name, aliases, created_at) VALUES ${rows}`);
}
console.log(`customers: ${custByKey.size - created.length} matched, ${created.length} created${DRY ? " (dry)" : ""}`);

// --- 3. link assets --------------------------------------------------------
const assets = await ch(`SELECT id, name, resource_id FROM eventscale.infra_assets FINAL`, { json: true });
// Existing links per asset, so an asset the sheet re-points is detached from
// the customers it no longer belongs to instead of accumulating shares > 1.
const existing = new Map();
for (const l of await ch(
  `SELECT asset_id, customer_id FROM eventscale.customer_asset_links FINAL WHERE unlinked = 0 AND customer_id != ''`,
  { json: true }
)) {
  const bucket = existing.get(l.asset_id);
  if (bucket) bucket.push(l.customer_id);
  else existing.set(l.asset_id, [l.customer_id]);
}
// Explicit unlinks and hand-made links are left alone. Links imported from the
// old CSV are not: the ASG sheet supersedes them.
const manual = new Set(
  (await ch(
    `SELECT DISTINCT asset_id FROM eventscale.customer_asset_links FINAL
     WHERE unlinked = 1 OR (source = 'manual' AND matched_on != 'csv')`,
    { json: true }
  )).map((r) => r.asset_id)
);

// Mirrors asgCustomersFor() in src/lib/asg-customer-map.ts: exact name, then
// token set (region prefixes move around), then prefix. No interior substring
// match - it maps "NV_PROD_UMS_RO_scale" onto the unrelated group "prod_ums".
const NOISE = /(?:[_-](?:asglogbackup|asglog|logs?|scale[_-]?in[_-]?guard|lambdafunction|metav\d+|backup))+$/g;
const tokenKey = (raw) =>
  String(raw || "").toLowerCase().replace(/\.[a-z0-9-]+$/, "").replace(NOISE, "")
    .split(/[^a-z0-9]+/).filter(Boolean).sort().join("_");

const BY_TOKENS = new Map();
for (const key of KEYS) {
  const tk = tokenKey(key);
  BY_TOKENS.set(tk, BY_TOKENS.has(tk) ? null : key);
}

function resolve(name, rid) {
  const hays = [name, rid].map((s) => String(s || "").toLowerCase().trim()).filter(Boolean);
  for (const h of hays) {
    const k = ASG_MAP[h] ? h : ASG_MAP[h.replace(NOISE, "")] ? h.replace(NOISE, "") : null;
    if (k) return { key: k, customers: ASG_MAP[k], confidence: "exact" };
  }
  for (const h of hays) {
    const k = BY_TOKENS.get(tokenKey(h));
    if (k) return { key: k, customers: ASG_MAP[k], confidence: "tokens" };
  }
  // Prefix matching only on single-customer ASGs - see asg-customer-map.ts.
  for (const key of KEYS) {
    if (ASG_MAP[key].length > 1) continue;
    if (hays.some((h) => h.startsWith(key) && /[^a-z0-9]/.test(h.charAt(key.length)))) {
      return { key, customers: ASG_MAP[key], confidence: "prefix" };
    }
  }
  return null;
}

const rows = [];
const hitAsgs = new Set();
const byConfidence = {};
let skippedManual = 0;
let unmatched = 0;
let detached = 0;
for (const a of assets) {
  if (manual.has(a.id)) {
    skippedManual++;
    continue;
  }
  const hit = resolve(a.name, a.resource_id);
  if (!hit) {
    unmatched++;
    continue;
  }
  hitAsgs.add(hit.key);
  byConfidence[hit.confidence] = (byConfidence[hit.confidence] || 0) + 1;
  const targets = hit.customers.map((k) => custByKey.get(k)).filter(Boolean);
  const share = Math.round((1 / targets.length) * 1e6) / 1e6;
  for (const t of targets) {
    rows.push(`('${esc(a.id)}','${esc(t.id)}','auto','${esc(hit.key)}',${share},0,'${nowSql()}')`);
  }
  const keep = new Set(targets.map((t) => t.id));
  for (const stale of existing.get(a.id) || []) {
    if (keep.has(stale)) continue;
    rows.push(`('${esc(a.id)}','${esc(stale)}','auto','${esc(hit.key)}',0,1,'${nowSql()}')`);
    detached++;
  }
}

console.log(
  `assets: ${assets.length} total, ${assets.length - unmatched - skippedManual} matched an ASG ` +
    `(${hitAsgs.size}/${KEYS.length} sheet rows seen), ${skippedManual} left alone (manual/unlinked), ${unmatched} unmatched`
);
console.log(`  match confidence: ${JSON.stringify(byConfidence)}`);
console.log(`links to write: ${rows.length} (${detached} stale links detached)`);

if (!DRY && rows.length) {
  for (let i = 0; i < rows.length; i += 5000) {
    await ch(
      `INSERT INTO eventscale.customer_asset_links (asset_id, customer_id, source, matched_on, share, unlinked, updated_at) VALUES ` +
        rows.slice(i, i + 5000).join(",")
    );
  }
  await ch(`OPTIMIZE TABLE eventscale.customer_asset_links FINAL`);
}

// --- 4. verify: per-customer spend must sum back to the fleet total ---------
if (!DRY) {
  const [check] = await ch(
    `SELECT
       round(sum(a.est_monthly_cost * l.share), 2) AS attributed,
       round((SELECT sum(est_monthly_cost) FROM eventscale.infra_assets FINAL
              WHERE id IN (SELECT DISTINCT asset_id FROM eventscale.customer_asset_links FINAL WHERE unlinked=0)), 2) AS linked_fleet
     FROM eventscale.infra_assets a FINAL
     INNER JOIN eventscale.customer_asset_links l FINAL ON l.asset_id = a.id AND l.unlinked = 0`,
    { json: true }
  );
  const drift = Math.abs(Number(check.attributed) - Number(check.linked_fleet));
  console.log(`verify: attributed $${check.attributed} vs linked fleet $${check.linked_fleet} (drift $${drift.toFixed(2)})`);
  if (drift > 1) {
    console.error("FAIL: shares do not sum to 1 per asset");
    process.exit(1);
  }
  console.log("OK — shared ASG costs split without double-counting");
}
