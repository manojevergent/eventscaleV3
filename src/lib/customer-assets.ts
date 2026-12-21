import { randomUUID } from "crypto";
import { chInsertRows, chSelect } from "@/lib/clickhouse";
import { ensureSchema } from "@/lib/schema";
import { listAssets, type InfraAsset } from "@/lib/accounts";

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
  source: "manual" | "auto" | null;
  matchedOn: string | null;
  ignored: boolean;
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
    // Dedup case-insensitively: group by lower(name), pick the most-linked row's id/name/aliases.
    const rows = await chSelect<{ id: string; name: string; aliases: string; created_at: string }>(
      `SELECT id, name, aliases, '' AS created_at
       FROM (
         SELECT id, name, aliases, created_at,
                row_number() OVER (PARTITION BY lower(name) ORDER BY created_at DESC, id ASC) AS rn
         FROM eventscale.customers FINAL
       )
       WHERE rn = 1
       ORDER BY lower(name)`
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
  const rows = await chSelect<{ id: string; name: string; aliases: string; created_at: string }>(
    `SELECT id, name, aliases, created_at FROM eventscale.customers FINAL WHERE id = {id:String} LIMIT 1`,
    { id }
  );
  if (!rows.length) return;
  await chInsertRows("eventscale.customers", [{ ...rows[0], name: "", aliases: "[]", created_at: nowSql() }]);
}

async function listLinks() {
  try {
    return await chSelect<{ asset_id: string; customer_id: string; source: string; matched_on: string; unlinked: number }>(
      `SELECT asset_id, customer_id, source, matched_on, unlinked FROM eventscale.customer_asset_links FINAL`
    );
  } catch {
    return [];
  }
}

async function writeLink(row: { asset_id: string; customer_id: string; source: string; matched_on: string; unlinked: number }) {
  await chInsertRows("eventscale.customer_asset_links", [{ ...row, updated_at: nowSql() }]);
}

export async function linkAssets(input: { assetIds: string[]; customerId: string; source?: "manual" | "auto"; matchedOn?: string }) {
  if (!input.assetIds.length) return 0;
  const customers = await listCustomerRecords();
  const customer = customers.find((c) => c.id === input.customerId);
  if (!customer) throw new Error("Customer not found");
  for (const assetId of input.assetIds) {
    await writeLink({
      asset_id: assetId,
      customer_id: input.customerId,
      source: input.source || "manual",
      matched_on: input.matchedOn || "manual",
      unlinked: 0,
    });
  }
  return input.assetIds.length;
}

export async function unlinkAssets(assetIds: string[]) {
  const links = await listLinks();
  const byId = new Map(links.map((l) => [l.asset_id, l]));
  for (const id of assetIds) {
    const prev = byId.get(id);
    await writeLink({
      asset_id: id,
      customer_id: prev?.customer_id || "",
      source: prev?.source || "manual",
      matched_on: prev?.matched_on || "",
      unlinked: 1,
    });
  }
  return assetIds.length;
}

export async function applyAutoLinks(): Promise<{ linked: number; skipped: number; ambiguous: number }> {
  await ensureSchema();
  const [customers, assets, links] = await Promise.all([listCustomerRecords(), listAssets(), listLinks()]);
  const byAsset = new Map(links.map((l) => [l.asset_id, l]));
  let linked = 0;
  let skipped = 0;
  let ambiguous = 0;
  for (const asset of assets) {
    const id = asset.id || "";
    if (!id) continue;
    const existing = byAsset.get(id);
    if (existing && Number(existing.unlinked) === 1) {
      skipped++;
      continue;
    }
    if (existing && existing.source === "manual" && existing.customer_id && Number(existing.unlinked) !== 1) {
      skipped++;
      continue;
    }
    const suggestion = suggestCustomer(asset, customers);
    if (!suggestion) {
      if (existing?.source === "auto") continue;
      ambiguous++;
      continue;
    }
    if (existing && existing.customer_id === suggestion.customer.id && Number(existing.unlinked) !== 1) {
      skipped++;
      continue;
    }
    await writeLink({
      asset_id: id,
      customer_id: suggestion.customer.id,
      source: "auto",
      matched_on: suggestion.alias,
      unlinked: 0,
    });
    linked++;
  }
  return { linked, skipped, ambiguous };
}

export async function mappingBoard() {
  await ensureSchema();
  const [customers, assets, links] = await Promise.all([listCustomerRecords(), listAssets(), listLinks()]);
  const byAsset = new Map(links.map((l) => [l.asset_id, l]));

  // Build a lookup from ANY customer ID (canonical or old duplicate) → canonical CustomerRecord.
  // This handles cases where asset links still point to non-canonical IDs from before dedup migration.
  const customerByName = new Map(customers.map((c) => [c.name.toLowerCase(), c]));
  const allIdRows = await chSelect<{ id: string; name: string }>(
    `SELECT id, name FROM eventscale.customers FINAL WHERE name != ''`
  );
  const customerById = new Map<string, CustomerRecord>();
  for (const row of allIdRows) {
    const canonical = customerByName.get(row.name.toLowerCase());
    if (canonical) customerById.set(row.id, canonical);
  }
  // Also ensure canonical IDs are directly in the map
  for (const c of customers) customerById.set(c.id, c);
  const mapped: MappedAsset[] = assets.map((a) => {
    const id = a.id || "";
    const link = byAsset.get(id);
    const ignored = Number(link?.unlinked) === 1;
    const active = link && !ignored && link.customer_id;
    const suggestion = suggestCustomer(a, customers);
    return {
      id,
      name: a.name,
      resourceId: a.resource_id,
      resourceType: a.resource_type,
      service: a.service,
      region: a.region,
      provider: a.provider,
      spend: Number(a.est_monthly_cost || 0),
      customerId: active ? link.customer_id : null,
      customerName: active ? customerById.get(link.customer_id)?.name || null : null,
      source: active ? (link.source as "manual" | "auto") : null,
      matchedOn: active ? link.matched_on : null,
      ignored,
      suggestedCustomerId: suggestion?.customer.id || null,
      suggestedCustomerName: suggestion?.customer.name || null,
      suggestedReason: suggestion ? `Name token “${suggestion.alias}”` : null,
    };
  });
  const byCustomer = customers.map((c) => {
    // Match assets linked to any ID that resolves to this customer (handles pre-migration IDs)
    const rows = mapped.filter((m) => m.customerId && customerById.get(m.customerId)?.id === c.id);
    return {
      ...c,
      assetCount: rows.length,
      spend: rows.reduce((sum, r) => sum + r.spend, 0),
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
      spend: mapped.reduce((sum, r) => sum + r.spend, 0),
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
