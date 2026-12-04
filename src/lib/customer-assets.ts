import { randomUUID } from "crypto";
import { chInsertRows, chSelect } from "@/lib/clickhouse";
import { ensureSchema } from "@/lib/schema";
import { listAssets, type InfraAsset } from "@/lib/accounts";
import { asgCustomersFor, ASG_CUSTOMER_MAP } from "@/lib/asg-customer-map";

export interface CustomerRecord {
  id: string;
  name: string;
  aliases: string[];
  created_at?: string;
}

export interface MappedAsset {
  id: string;
  name: string;
  resourceId: string;
  resourceType: string;
  service: string;
  region: string;
  provider: string;
  spend: number;
  customerId: string | null;
  customerName: string | null;
  source: "manual" | "auto" | "asg-inherit" | null;
  matchedOn: string | null;
  ignored: boolean;
  customers: Array<{ id: string; name: string; share: number; spend: number }>;
  suggestedCustomerId: string | null;
  suggestedCustomerName: string | null;
  suggestedReason: string | null;
}

const SKIP_TOKENS = new Set([
  "prod",
  "production",
  "staging",
  "stage",
  "dev",
  "development",
  "test",
  "qa",
  "demo",
  "sandbox",
  "web",
  "app",
  "api",
  "svc",
  "service",
  "backend",
  "frontend",
  "asg",
  "ecs",
  "eks",
  "ec2",
  "rds",
  "s3",
  "elb",
  "alb",
  "nlb",
  "lambda",
  "cluster",
  "node",
  "group",
  "auto",
  "scaling",
  "ums",
  "cms",
  "cdn",
  "cache",
  "db",
  "sql",
  "net",
  "internal",
  "shared",
  "platform",
  "infra",
  "default",
]);

function nowSql() {
  return new Date().toISOString().slice(0, 19).replace("T", " ");
}

function slugToken(value: string): string {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function parseAliases(raw: string | string[]): string[] {
  if (Array.isArray(raw)) return raw.map((a) => slugToken(a)).filter(Boolean);
  try {
    const parsed = JSON.parse(raw || "[]");
    if (Array.isArray(parsed)) return parsed.map((a) => slugToken(String(a))).filter(Boolean);
  } catch {
    /* fall through */
  }
  return String(raw || "")
    .split(/[,;]+/)
    .map((a) => slugToken(a))
    .filter(Boolean);
}

export function customerTokens(name: string, aliases: string[]): string[] {
  const fromName = slugToken(name)
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !SKIP_TOKENS.has(t));
  const extra = aliases
    .flatMap((a) => slugToken(a).split(/\s+/))
    .filter((t) => t.length >= 3 && !SKIP_TOKENS.has(t));
  const phrase = [slugToken(name), ...aliases.map(slugToken)].filter((t) => t.includes(" ") || t.length >= 3);
  return [...new Set([...fromName, ...extra, ...phrase.map((p) => p.replace(/\s+/g, ""))])].filter(Boolean);
}

function haystack(asset: InfraAsset): string {
  return [asset.name, asset.resource_id, asset.resource_type, asset.service, asset.metadata || ""].join(" ").toLowerCase();
}

function tokenBoundaryMatch(text: string, alias: string): boolean {
  if (!alias) return false;
  const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "i").test(text);
}

export function matchCustomerFromText(
  text: string,
  customers: CustomerRecord[]
): { customer: CustomerRecord; alias: string } | null {
  const hay = String(text || "").toLowerCase();
  if (!hay.trim()) return null;
  const hits: Array<{ customer: CustomerRecord; alias: string }> = [];
  for (const customer of customers) {
    const tokens = customerTokens(customer.name, customer.aliases).sort((a, b) => b.length - a.length);
    const alias = tokens.find((t) => tokenBoundaryMatch(hay, t));
    if (alias) hits.push({ customer, alias });
  }
  if (!hits.length) return null;
  hits.sort((a, b) => b.alias.length - a.alias.length);
  if (hits.length > 1 && hits[0].alias.length === hits[1].alias.length && hits[0].customer.id !== hits[1].customer.id) {
    return null;
  }
  return hits[0];
}

export function suggestCustomer(
  asset: InfraAsset,
  customers: CustomerRecord[]
): { customer: CustomerRecord; alias: string } | null {
  return matchCustomerFromText(haystack(asset), customers);
}

export async function listCustomerRecords(): Promise<CustomerRecord[]> {
  await ensureSchema();
  try {
    const rows = await chSelect<{ id: string; name: string; aliases: string; created_at: string }>(
      `SELECT id, name, aliases, created_at FROM eventscale.customers FINAL ORDER BY name`
    );
    return rows
      .filter((r) => r.name)
      .map((r) => ({ id: r.id, name: r.name, aliases: parseAliases(r.aliases), created_at: r.created_at }));
  } catch {
    return [];
  }
}

export async function upsertCustomer(input: { id?: string; name: string; aliases?: string[] }): Promise<CustomerRecord> {
  await ensureSchema();
  const name = String(input.name || "").trim();
  if (!name) throw new Error("Customer name is required");
  const id = input.id || "cus_" + randomUUID().replace(/-/g, "").slice(0, 16);
  const aliases = customerTokens(name, input.aliases || []);
  const now = nowSql();
  await chInsertRows("eventscale.customers", [{ id, name, aliases: JSON.stringify(aliases), created_at: now }]);
  return { id, name, aliases, created_at: now };
}

export async function deleteCustomer(id: string): Promise<void> {
  const { chExec } = await import("@/lib/clickhouse");
  await chExec(`ALTER TABLE eventscale.customers DELETE WHERE id = {id:String}`, { id }).catch(() => {});
  await chExec(`ALTER TABLE eventscale.customer_asset_links UPDATE unlinked = 1 WHERE customer_id = {id:String}`, { id }).catch(() => {});
}

export async function unlinkCustomerAssets(customerId: string): Promise<number> {
  const { chExec, chSelect } = await import("@/lib/clickhouse");
  const rows = await chSelect<{ c: string }>(
    `SELECT count() AS c FROM eventscale.customer_asset_links FINAL WHERE customer_id = {customerId:String} AND unlinked = 0`,
    { customerId }
  );
  const count = Number(rows[0]?.c) || 0;
  await chExec(
    `ALTER TABLE eventscale.customer_asset_links UPDATE unlinked = 1 WHERE customer_id = {customerId:String}`,
    { customerId }
  ).catch(() => {});
  return count;
}

async function listLinks() {
  try {
    return await chSelect<{ asset_id: string; customer_id: string; source: string; matched_on: string; share: number; unlinked: number }>(
      `SELECT asset_id, customer_id, source, matched_on, share, unlinked FROM eventscale.customer_asset_links FINAL`
    );
  } catch {
    return [];
  }
}

// An asset can now be linked to several customers (shared ASGs), so index the
// link rows by asset instead of assuming one row each.
function groupLinksByAsset<T extends { asset_id: string }>(links: T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const l of links) {
    const bucket = out.get(l.asset_id);
    if (bucket) bucket.push(l);
    else out.set(l.asset_id, [l]);
  }
  return out;
}

async function writeLinks(rows: Array<{ asset_id: string; customer_id: string; source: string; matched_on: string; share: number; unlinked: number }>) {
  if (!rows.length) return;
  const now = nowSql();
  const chunk = 5000;
  const stamped = rows.map((r) => ({ ...r, updated_at: now }));
  for (let i = 0; i < stamped.length; i += chunk) {
    await chInsertRows("eventscale.customer_asset_links", stamped.slice(i, i + chunk));
  }
}

export async function linkAssets(input: { assetIds: string[]; customerId: string; source?: "manual" | "auto"; matchedOn?: string; share?: number }) {
  if (!input.assetIds.length) return 0;
  const customers = await listCustomerRecords();
  const customer = customers.find((c) => c.id === input.customerId);
  if (!customer) throw new Error("Customer not found");

  await writeLinks(
    input.assetIds.map((assetId) => ({
      asset_id: assetId,
      customer_id: input.customerId,
      source: input.source || "manual",
      matched_on: input.matchedOn || "manual",
      share: input.share ?? 1,
      unlinked: 0,
    }))
  );
  return input.assetIds.length;
}

export async function unlinkAssets(assetIds: string[]) {
  if (!assetIds.length) return 0;
  const byId = groupLinksByAsset(await listLinks());
  // Unlinking an asset detaches every customer it was shared with.
  const rows = assetIds.flatMap((id) => {
    const prev = byId.get(id) || [];
    if (!prev.length) return [{ asset_id: id, customer_id: "", source: "manual", matched_on: "", share: 1, unlinked: 1 }];
    return prev.map((l) => ({
      asset_id: id,
      customer_id: l.customer_id,
      source: l.source || "manual",
      matched_on: l.matched_on || "",
      share: Number(l.share) || 1,
      unlinked: 1,
    }));
  });
  await writeLinks(rows);
  return assetIds.length;
}

// Display name for a customer key from the ASG sheet: ASTRO_CA -> "Astro Ca",
// TV_ASAHI -> "TV Asahi". Only used when the customer does not exist yet.
function asgCustomerDisplayName(key: string): string {
  return key
    .split("_")
    .map((w) => (w.length <= 3 ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
    .join(" ");
}

// Resolve every customer named in the ASG sheet to a roster record, creating
// the ones that do not exist yet. Matching is case-insensitive on name and
// alias, so SONY reuses "Sony" rather than creating a duplicate.
async function resolveAsgCustomers(customers: CustomerRecord[]): Promise<Map<string, CustomerRecord>> {
  const byKey = new Map<string, CustomerRecord>();
  const index = new Map<string, CustomerRecord>();
  for (const c of customers) {
    index.set(slugToken(c.name).replace(/\s+/g, ""), c);
    for (const a of c.aliases) index.set(slugToken(a).replace(/\s+/g, ""), c);
  }
  const wanted = new Set(Object.values(ASG_CUSTOMER_MAP).flat());
  for (const key of wanted) {
    const norm = slugToken(key).replace(/\s+/g, "");
    const hit = index.get(norm);
    if (hit) {
      byKey.set(key, hit);
      continue;
    }
    const created = await upsertCustomer({ name: asgCustomerDisplayName(key), aliases: [key.toLowerCase(), norm] });
    index.set(norm, created);
    byKey.set(key, created);
  }
  return byKey;
}

/**
 * When ASG instances are recycled (terminated + replaced), the new instance IDs
 * are brand new assets with no customer_asset_links entry. This function
 * propagates existing links to those new members automatically.
 *
 * Group key = region::service::name — EC2 instances in the same ASG share the
 * same Name tag, so all members of the fleet have an identical key.
 *
 * Rules:
 *   - Deliberate unlinks (unlinked=1) are never overwritten.
 *   - manual/auto links always win — only unlinked assets are targeted.
 *   - Inherited links use source="asg-inherit" so they're visually distinct
 *     and can be unlinked individually without affecting siblings.
 */
export async function applyAsgInheritance(
  preloaded?: { assets: Awaited<ReturnType<typeof listAssets>>; links: Awaited<ReturnType<typeof listLinks>> }
): Promise<{ inherited: number }> {
  if (!preloaded) await ensureSchema();
  const assets = preloaded?.assets ?? await listAssets();
  const links = preloaded?.links ?? await listLinks();
  const byAsset = groupLinksByAsset(links);

  type Tpl = { customer_id: string; share: number };

  // Build group → consensus customers from already-linked members.
  const groupTemplates = new Map<string, Tpl[]>();
  for (const asset of assets) {
    const id = asset.id || "";
    if (!id) continue;
    const active = (byAsset.get(id) || []).filter((l) => Number(l.unlinked) !== 1 && l.customer_id);
    if (!active.length) continue;
    const key = `${asset.region}::${asset.service}::${asset.name || asset.resource_id}`;
    if (!groupTemplates.has(key)) {
      groupTemplates.set(key, active.map((l) => ({ customer_id: l.customer_id, share: Number(l.share) || 1 })));
    } else {
      const tpl = groupTemplates.get(key)!;
      for (const l of active) {
        if (!tpl.some((t) => t.customer_id === l.customer_id)) {
          tpl.push({ customer_id: l.customer_id, share: Number(l.share) || 1 });
        }
      }
    }
  }

  const pending: Array<{ asset_id: string; customer_id: string; source: string; matched_on: string; share: number; unlinked: number }> = [];
  let inherited = 0;

  for (const asset of assets) {
    const id = asset.id || "";
    if (!id) continue;
    const existing = byAsset.get(id) || [];
    // Respect deliberate unlinks.
    if (existing.some((l) => Number(l.unlinked) === 1)) continue;
    // Don't overwrite manual or static-map auto links.
    if (existing.some((l) => (l.source === "manual" || l.source === "auto") && l.customer_id && Number(l.unlinked) !== 1)) continue;

    const key = `${asset.region}::${asset.service}::${asset.name || asset.resource_id}`;
    const tpl = groupTemplates.get(key);
    if (!tpl) continue;

    // Skip if already has exactly these links via asg-inherit.
    const currentInherited = existing.filter((l) => l.source === "asg-inherit" && Number(l.unlinked) !== 1 && l.customer_id);
    if (currentInherited.length === tpl.length && tpl.every((t) => currentInherited.some((c) => c.customer_id === t.customer_id))) continue;

    for (const t of tpl) {
      pending.push({ asset_id: id, customer_id: t.customer_id, source: "asg-inherit", matched_on: key, share: t.share, unlinked: 0 });
    }
    // Tombstone old asg-inherit links that are no longer in the template
    // (e.g. a customer was removed from the ASG mapping). Without this, the
    // old link persists and double-counts the asset's cost for that customer.
    for (const old of existing) {
      if (old.source !== "asg-inherit" || Number(old.unlinked) === 1) continue;
      if (!tpl.some((t) => t.customer_id === old.customer_id)) {
        pending.push({ asset_id: id, customer_id: old.customer_id, source: "asg-inherit", matched_on: key, share: 0, unlinked: 1 });
      }
    }
    inherited++;
  }

  if (pending.length) await writeLinks(pending);
  return { inherited };
}

export async function applyAutoLinks(): Promise<{ linked: number; skipped: number; ambiguous: number; asgMapped: number; customersCreated: number; asgInherited: number }> {
  await ensureSchema();
  const [customers, assets, links] = await Promise.all([listCustomerRecords(), listAssets(), listLinks()]);
  const byAsset = groupLinksByAsset(links);
  const asgCustomers = await resolveAsgCustomers(customers);
  const customersCreated = asgCustomers.size - new Set([...asgCustomers.values()].filter((c) => customers.some((o) => o.id === c.id))).size;

  const pending: Array<{ asset_id: string; customer_id: string; source: string; matched_on: string; share: number; unlinked: number }> = [];
  let linked = 0;
  let skipped = 0;
  let ambiguous = 0;
  let asgMapped = 0;

  for (const asset of assets) {
    const id = asset.id || "";
    if (!id) continue;
    const existing = byAsset.get(id) || [];
    // A deliberate unlink or a hand-made mapping always wins over automation.
    if (existing.some((l) => Number(l.unlinked) === 1)) {
      skipped++;
      continue;
    }
    if (existing.some((l) => l.source === "manual" && l.customer_id)) {
      skipped++;
      continue;
    }

    // The FinOps ASG sheet is authoritative; fall back to token matching.
    const asg = asgCustomersFor(asset.name || "", asset.resource_id || "");
    const targets = asg
      ? asg.customers.map((key) => asgCustomers.get(key)).filter((c): c is CustomerRecord => Boolean(c))
      : (() => {
          const s = suggestCustomer(asset, customers);
          return s ? [s.customer] : [];
        })();

    if (!targets.length) {
      if (existing.length && existing[0].source === "auto") continue;
      ambiguous++;
      continue;
    }

    // Shared ASGs split their cost evenly so per-customer spend still sums to
    // the real bill instead of counting the group once per customer.
    const share = Math.round((1 / targets.length) * 1e6) / 1e6;
    const matchedOn = asg ? asg.key : suggestCustomer(asset, customers)?.alias || "auto";
    const currentIds = new Set(existing.filter((l) => Number(l.unlinked) !== 1).map((l) => l.customer_id));
    const sameShare = existing.every((l) => Math.abs((Number(l.share) || 1) - share) < 1e-6);
    if (sameShare && currentIds.size === targets.length && targets.every((t) => currentIds.has(t.id))) {
      skipped++;
      continue;
    }

    for (const target of targets) {
      pending.push({ asset_id: id, customer_id: target.id, source: "auto", matched_on: matchedOn, share, unlinked: 0 });
    }
    // Drop customers this asset used to be linked to but no longer maps to.
    for (const stale of existing) {
      if (Number(stale.unlinked) === 1) continue;
      if (!targets.some((t) => t.id === stale.customer_id)) {
        pending.push({ asset_id: id, customer_id: stale.customer_id, source: "auto", matched_on: matchedOn, share: 0, unlinked: 1 });
      }
    }
    linked++;
    if (asg) asgMapped++;
  }

  await writeLinks(pending);
  // Re-read links after the write so applyAsgInheritance sees the updated state,
  // but reuse the already-loaded assets to avoid a second round-trip.
  const freshLinks = await listLinks();
  const { inherited: asgInherited } = await applyAsgInheritance({ assets, links: freshLinks });
  return { linked, skipped, ambiguous, asgMapped, customersCreated, asgInherited };
}

let boardCache: { ts: number; data: Awaited<ReturnType<typeof mappingBoardInner>> } | null = null;
const BOARD_CACHE_TTL_MS = 60_000;

export function invalidateMappingBoard(): void {
  boardCache = null;
}

export async function mappingBoard() {
  if (boardCache && Date.now() - boardCache.ts < BOARD_CACHE_TTL_MS) return boardCache.data;
  const data = await mappingBoardInner();
  boardCache = { ts: Date.now(), data };
  return data;
}

async function mappingBoardInner() {
  await ensureSchema();
  const [customers, assets, links] = await Promise.all([listCustomerRecords(), listAssets(), listLinks()]);
  const byAsset = groupLinksByAsset(links);
  const customerById = new Map(customers.map((c) => [c.id, c]));
  const mapped: MappedAsset[] = assets.map((a) => {
    const id = a.id || "";
    const all = byAsset.get(id) || [];
    const ignored = all.some((l) => Number(l.unlinked) === 1);
    const active = ignored ? [] : all.filter((l) => l.customer_id);
    const primary = active[0];
    const suggestion = suggestCustomer(a, customers);
    const asg = asgCustomersFor(a.name || "", a.resource_id || "");
    return {
      id,
      name: a.name,
      resourceId: a.resource_id,
      resourceType: a.resource_type,
      service: a.service,
      region: a.region,
      provider: a.provider,
      spend: Number(a.est_monthly_cost || 0),
      customerId: primary ? primary.customer_id : null,
      customerName: primary ? customerById.get(primary.customer_id)?.name || null : null,
      // Shared ASGs are linked to several customers at once.
      customers: active.map((l) => ({
        id: l.customer_id,
        name: customerById.get(l.customer_id)?.name || l.customer_id,
        share: Number(l.share) || 1,
        spend: Math.round(Number(a.est_monthly_cost || 0) * (Number(l.share) || 1) * 100) / 100,
      })),
      source: primary ? (primary.source as "manual" | "auto") : null,
      matchedOn: primary ? primary.matched_on : null,
      ignored,
      suggestedCustomerId: suggestion?.customer.id || null,
      suggestedCustomerName: asg ? asg.customers.join(", ") : suggestion?.customer.name || null,
      suggestedReason: asg
        ? `ASG sheet “${asg.key}”${asg.customers.length > 1 ? ` (split ${asg.customers.length} ways)` : ""}`
        : suggestion
          ? `Name token “${suggestion.alias}”`
          : null,
    };
  });
  const byCustomer = customers.map((c) => {
    const rows = mapped.flatMap((m) => m.customers.filter((x) => x.id === c.id));
    return {
      ...c,
      assetCount: rows.length,
      spend: Math.round(rows.reduce((sum, r) => sum + r.spend, 0) * 100) / 100,
    };
  });
  const linked = mapped.filter((m) => m.customerId).length;
  return {
    customers: byCustomer,
    assets: mapped,
    totals: {
      assets: mapped.length,
      linked,
      unmapped: mapped.filter((m) => !m.customerId && !m.ignored).length,
      ignored: mapped.filter((m) => m.ignored).length,
      coveragePct: mapped.length ? Math.round((linked / mapped.length) * 1000) / 10 : 0,
      // Each asset counted once; the per-customer split lives in m.customers.
      spend: Math.round(mapped.reduce((sum, r) => sum + r.spend, 0) * 100) / 100,
    },
  };
}

function csvEscape(v: unknown): string {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function mappingToCsv(board: Awaited<ReturnType<typeof mappingBoard>>): string {
  const header = [
    "asset_id",
    "resource_id",
    "asset_name",
    "resource_type",
    "service",
    "region",
    "provider",
    "customer",
    "aliases",
    "source",
  ];
  const aliasByCustomer = new Map(board.customers.map((c) => [c.name, c.aliases.join("|")]));
  const lines = [header.join(",")];
  for (const a of board.assets) {
    lines.push(
      [
        a.id,
        a.resourceId,
        a.name,
        a.resourceType,
        a.service,
        a.region,
        a.provider,
        a.customerName || "",
        a.customerName ? aliasByCustomer.get(a.customerName) || "" : "",
        a.source || "",
      ]
        .map(csvEscape)
        .join(",")
    );
  }
  return lines.join("\n");
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') inQuotes = false;
      else cell += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n") {
      row.push(cell.replace(/\r$/, ""));
      if (row.some((x) => x.length)) rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell.length || row.length) {
    row.push(cell.replace(/\r$/, ""));
    rows.push(row);
  }
  return rows;
}

function col(header: string[], names: string[]): number {
  const want = names.map((s) => s.toLowerCase().replace(/[^a-z0-9]/g, ""));
  return header.findIndex((h) => want.includes(h.toLowerCase().replace(/[^a-z0-9]/g, "")));
}

export async function importMappingCsv(csv: string): Promise<{ linked: number; unlinked: number; customers: number; unmatched: number }> {
  await ensureSchema();
  const table = parseCsv(csv);
  if (table.length < 2) return { linked: 0, unlinked: 0, customers: 0, unmatched: 0 };
  const header = table[0];
  const iId = col(header, ["asset_id", "id"]);
  const iRes = col(header, ["resource_id", "resourceid", "resource"]);
  const iName = col(header, ["asset_name", "name", "asset"]);
  const iCust = col(header, ["customer", "customer_name", "tenant"]);
  const iAlias = col(header, ["aliases", "alias"]);
  const assets = await listAssets();
  const byId = new Map(assets.filter((a) => a.id).map((a) => [a.id as string, a]));
  const byRes = new Map(assets.map((a) => [String(a.resource_id || "").toLowerCase(), a]));
  const byName = new Map(assets.map((a) => [String(a.name || "").toLowerCase(), a]));
  const customerCache = new Map<string, string>();
  let linked = 0;
  let unlinked = 0;
  let unmatched = 0;
  let customersCreated = 0;

  async function customerIdFor(name: string, aliases: string[]): Promise<string> {
    const key = name.toLowerCase();
    if (customerCache.has(key)) return customerCache.get(key)!;
    const existing = (await listCustomerRecords()).find((c) => c.name.toLowerCase() === key);
    if (existing) {
      const merged = [...new Set([...existing.aliases, ...aliases])];
      await upsertCustomer({ id: existing.id, name: existing.name, aliases: merged });
      customerCache.set(key, existing.id);
      return existing.id;
    }
    const created = await upsertCustomer({ name, aliases });
    customerCache.set(key, created.id);
    customersCreated++;
    return created.id;
  }

  const toLink: Array<{ assetId: string; customerId: string }> = [];
  const toUnlink: string[] = [];

  for (const r of table.slice(1)) {
    const id = iId >= 0 ? r[iId]?.trim() : "";
    const resId = iRes >= 0 ? r[iRes]?.trim() : "";
    const name = iName >= 0 ? r[iName]?.trim() : "";
    const customer = iCust >= 0 ? r[iCust]?.trim() : "";
    const aliases = iAlias >= 0 ? r[iAlias].split(/[|,;]+/).map((s) => s.trim()).filter(Boolean) : [];
    const asset =
      (id ? byId.get(id) : undefined) ||
      (resId ? byRes.get(resId.toLowerCase()) : undefined) ||
      (name ? byName.get(name.toLowerCase()) : undefined);
    if (!asset?.id) {
      unmatched++;
      continue;
    }
    if (!customer) {
      toUnlink.push(asset.id);
      continue;
    }
    const customerId = await customerIdFor(customer, aliases);
    toLink.push({ assetId: asset.id, customerId });
  }

  const byCustomer = new Map<string, string[]>();
  for (const row of toLink) {
    const list = byCustomer.get(row.customerId) || [];
    list.push(row.assetId);
    byCustomer.set(row.customerId, list);
  }
  for (const [customerId, assetIds] of byCustomer) {
    await linkAssets({ assetIds, customerId, source: "manual", matchedOn: "csv" });
    linked += assetIds.length;
  }
  if (toUnlink.length) {
    await unlinkAssets(toUnlink);
    unlinked = toUnlink.length;
  }
  return { linked, unlinked, customers: customersCreated, unmatched };
}
