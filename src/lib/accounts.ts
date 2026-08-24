import { randomUUID } from "crypto";
import { chExec, chInsertRows, chSelect } from "@/lib/clickhouse";
import { encryptConfig, decryptConfig } from "@/lib/crypto";

export type ProviderType = "aws" | "gcp" | "newrelic" | (string & {});

export interface ProviderAccount {
  id: string;
  provider: ProviderType;
  name: string;
  config: Record<string, unknown>;
  enabled: boolean;
  status: string;
  lastSyncAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface AccountRow {
  id: string;
  provider: string;
  name: string;
  config: string;
  enabled: string | number;
  status: string;
  last_sync_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface InfraAsset {
  id?: string;
  account_id: string;
  provider: string;
  service: string;
  resource_id: string;
  resourceId?: string;
  region: string;
  name: string;
  resource_type: string;
  metadata: string;
  est_monthly_cost: string | number;
  discovered_at?: string;
}

// Secrets that must never be echoed back to the client.
const SECRET_KEYS = [
  "accessKeyId",
  "secretAccessKey",
  "sessionToken",
  "apiKey",
  "privateKey",
  "clientSecret",
  "clientEmail",
];

export function maskConfig(config: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(config || {})) {
    if (SECRET_KEYS.includes(k) && typeof v === "string" && v.length > 0) {
      out[k] = v.length > 8 ? v.slice(0, 4) + "••••••" + v.slice(-4) : "••••••";
    } else {
      out[k] = v;
    }
  }
  return out;
}

async function query<T>(q: string, params?: Record<string, unknown>): Promise<T[]> {
  try {
    return await chSelect<T>(q, params);
  } catch (err) {
    console.error("[accounts] query failed:", err);
    return [];
  }
}

function parseRow(row: AccountRow): ProviderAccount {
  let config: string;
  try {
    config = decryptConfig(row.config);
  } catch (err) {
    console.error("[accounts] decrypt failed for account:", row.id, String(err).slice(0, 200));
    config = "{}";
  }
  return {
    id: row.id,
    provider: row.provider as ProviderType,
    name: row.name,
    config: safeJson(config),
    enabled: Number(row.enabled) === 1,
    status: row.status || "demo",
    lastSyncAt: row.last_sync_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function safeJson(s: string): Record<string, unknown> {
  try {
    return JSON.parse(s || "{}");
  } catch {
    return {};
  }
}

export async function listAccounts(includeSecrets = false): Promise<ProviderAccount[]> {
  const rows = await query<AccountRow>(`
    SELECT id, provider, name, config, enabled, status, last_sync_at, created_at, updated_at
    FROM eventscale.provider_accounts
    FINAL
    WHERE enabled = 1
    ORDER BY created_at ASC
  `);
  return rows.map((r) => {
    const acc = parseRow(r);
    if (!includeSecrets) acc.config = maskConfig(acc.config);
    return acc;
  });
}

export async function getAccount(id: string, includeSecrets = false): Promise<ProviderAccount | null> {
  const rows = await query<AccountRow>(`
    SELECT id, provider, name, config, enabled, status, last_sync_at, created_at, updated_at
    FROM eventscale.provider_accounts FINAL
    WHERE id = {id:String} LIMIT 1
  `, { id });
  if (rows.length === 0) return null;
  const acc = parseRow(rows[0]);
  if (!includeSecrets) acc.config = maskConfig(acc.config);
  return acc;
}

export async function upsertAccount(input: {
  id?: string;
  provider: ProviderType;
  name: string;
  config: Record<string, unknown>;
  enabled?: boolean;
  status?: string;
}): Promise<ProviderAccount> {
  const id = input.id || "acc_" + randomUUID().replace(/-/g, "").slice(0, 16);
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  const configJson = encryptConfig(JSON.stringify(input.config || {}));
  const enabled = input.enabled === false ? 0 : 1;
  const status = input.status || (input.config?.demo ? "demo" : "configured");
  await chInsertRows("eventscale.provider_accounts", [
    {
      id,
      provider: input.provider,
      name: input.name,
      config: configJson,
      enabled,
      status,
      last_sync_at: null,
      created_at: now,
      updated_at: now,
    },
  ]);
  return (await getAccount(id, true))!;
}

export async function updateAccountStatus(id: string, status: string, lastSyncAt?: string): Promise<void> {
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  if (lastSyncAt) {
    await chExec(
      `INSERT INTO eventscale.provider_accounts
        (id, provider, name, config, enabled, status, last_sync_at, created_at, updated_at)
        SELECT id, provider, name, config, enabled, {status:String}, parseDateTimeBestEffort({ts:String}), created_at, {now:String}
        FROM eventscale.provider_accounts FINAL WHERE id = {id:String}`,
      { status, ts: lastSyncAt.slice(0, 19).replace("T", " "), now, id }
    );
    return;
  }
  await chExec(
    `INSERT INTO eventscale.provider_accounts
      (id, provider, name, config, enabled, status, last_sync_at, created_at, updated_at)
      SELECT id, provider, name, config, enabled, {status:String}, last_sync_at, created_at, {now:String}
      FROM eventscale.provider_accounts FINAL WHERE id = {id:String}`,
    { status, now, id }
  );
}

export async function deleteAccount(id: string): Promise<void> {
  await chExec(
    `INSERT INTO eventscale.provider_accounts
      (id, provider, name, config, enabled, status, last_sync_at, created_at, updated_at)
      SELECT id, provider, name, config, 0, 'disabled', last_sync_at, created_at, now()
      FROM eventscale.provider_accounts FINAL WHERE id = {id:String}`,
    { id }
  );
}

export async function storeAssets(
  accountId: string,
  provider: string,
  assets: Array<{
    service: string;
    resourceId: string;
    region: string;
    name: string;
    resourceType: string;
    metadata?: Record<string, unknown>;
    estMonthlyCost?: number;
  }>
): Promise<void> {
  if (assets.length === 0) return;
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  await chInsertRows(
    "eventscale.infra_assets",
    assets.map((a) => ({
      id: "ast_" + hash(accountId + "::" + provider + "::" + a.service + "::" + a.resourceId).toString(36).slice(0, 12),
      account_id: accountId,
      provider,
      service: a.service,
      resource_id: a.resourceId,
      region: a.region,
      name: a.name,
      resource_type: a.resourceType,
      metadata: JSON.stringify(a.metadata || {}),
      est_monthly_cost: Number(a.estMonthlyCost || 0),
      discovered_at: now,
    }))
  );
}

export async function listAssets(accountId?: string, provider?: string): Promise<InfraAsset[]> {
  const params: Record<string, unknown> = {};
  const where: string[] = [];
  if (accountId) {
    where.push("account_id = {accountId:String}");
    params.accountId = accountId;
  }
  if (provider) {
    where.push("provider = {provider:String}");
    params.provider = provider;
  }
  const w = where.length ? "WHERE " + where.join(" AND ") : "";
  return query<InfraAsset>(`
    SELECT id, account_id, provider, service, resource_id, region, name, resource_type, metadata,
           est_monthly_cost, discovered_at
    FROM eventscale.infra_assets FINAL
    ${w}
    ORDER BY est_monthly_cost DESC
  `, params);
}

export async function clearAssets(accountId?: string): Promise<void> {
  if (accountId) {
    await chExec("ALTER TABLE eventscale.infra_assets DELETE WHERE account_id = {accountId:String}", { accountId });
    return;
  }
  await chExec("ALTER TABLE eventscale.infra_assets DELETE WHERE 1=1");
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
