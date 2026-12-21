import { chExec, chInsertRows, chSelect } from "@/lib/clickhouse";
import { decryptConfig, encryptConfig, isEncrypted } from "@/lib/crypto";

const SECRET_KEYS = new Set(["smtp_pass", "smtp_user"]);

function isSecretKey(key: string): boolean {
  const k = key.toLowerCase();
  if (SECRET_KEYS.has(k)) return true;
  return /(_pass|_password|_secret|_token)$/.test(k);
}

function isMasked(value: string): boolean {
  return value.includes("••••");
}

export function maskSecret(value: string): string {
  if (!value) return "";
  if (value.length > 8) return value.slice(0, 2) + "••••••" + value.slice(-2);
  return "••••••";
}

export async function readAppConfig(): Promise<Record<string, string>> {
  const rows = await chSelect<{ key: string; value: string }>(
    "SELECT key, anyLast(value) AS value FROM eventscale.app_config GROUP BY key"
  );
  const out: Record<string, string> = {};
  for (const row of rows) {
    let value = row.value;
    if (isSecretKey(row.key) && isEncrypted(value)) {
      try {
        value = decryptConfig(value);
      } catch (err) {
        console.error("[app-config] decrypt failed for", row.key, String(err).slice(0, 120));
        value = "";
      }
    }
    out[row.key] = value;
  }
  return out;
}

export async function upsertAppConfig(entries: Record<string, string>, previous?: Record<string, string>): Promise<void> {
  for (const [rawKey, rawValue] of Object.entries(entries)) {
    const key = String(rawKey).replace(/[^a-zA-Z0-9_]/g, "");
    if (!key) continue;
    let value = String(rawValue ?? "");
    if (isSecretKey(key) && (isMasked(value) || value === "")) {
      if (previous && previous[key]) continue;
      if (!value) {
        await chExec("ALTER TABLE eventscale.app_config DELETE WHERE key = {key:String}", { key });
        continue;
      }
      continue;
    }
    if (isSecretKey(key) && value) {
      value = encryptConfig(value);
    }
    await chExec("ALTER TABLE eventscale.app_config DELETE WHERE key = {key:String}", { key });
    await chInsertRows("eventscale.app_config", [{ key, value }]);
  }
}

export function publicAppConfig(config: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(config)) {
    out[k] = isSecretKey(k) && v ? maskSecret(v) : v;
  }
  return out;
}
