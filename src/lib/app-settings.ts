import { chSelect } from "@/lib/clickhouse";
import { chInsertRows } from "@/lib/clickhouse";

export async function getSetting(key: string): Promise<string | null> {
  try {
    const rows = await chSelect<{ value: string }>(
      `SELECT value FROM eventscale.app_settings FINAL WHERE key = {key:String} LIMIT 1`,
      { key }
    );
    return rows[0]?.value ?? null;
  } catch {
    return null;
  }
}

export async function setSetting(key: string, value: string): Promise<void> {
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  await chInsertRows("eventscale.app_settings", [{ key, value, updated_at: now }]);
}
