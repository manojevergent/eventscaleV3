import { randomUUID } from "crypto";
import { chInsertRows, chSelect } from "@/lib/clickhouse";
import { ensureSchema } from "@/lib/schema";

const TABLES = ["focus_line_items", "resource_cost", "app_config", "users", "provider_accounts", "budgets", "alert_rules"];

export async function createBackup(createdBy: string) {
  await ensureSchema();
  const payload: Record<string, unknown[]> = {};
  for (const table of TABLES) {
    try {
      payload[table] = await chSelect(`SELECT * FROM eventscale.${table} LIMIT 20000`);
    } catch {
      payload[table] = [];
    }
  }
  const id = "bak_" + randomUUID().replace(/-/g, "").slice(0, 12);
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  const json = JSON.stringify(payload);
  await chInsertRows("eventscale.backups", [
    { id, created_at: now, tables: TABLES.join(","), payload: json, created_by: createdBy },
  ]);
  return { id, createdAt: now, bytes: json.length, tables: TABLES };
}

export async function restoreBackup(id: string) {
  await ensureSchema();
  const rows = await chSelect<{ payload: string }>(`SELECT payload FROM eventscale.backups WHERE id = {id:String} ORDER BY created_at DESC LIMIT 1`, { id });
  if (!rows.length) throw new Error("Backup not found");
  const payload = JSON.parse(rows[0].payload) as Record<string, Array<Record<string, unknown>>>;
  let restored = 0;
  for (const [table, values] of Object.entries(payload)) {
    if (!TABLES.includes(table) || !values?.length) continue;
    await chInsertRows("eventscale." + table, values);
    restored += values.length;
  }
  return { restored };
}

export async function listBackups() {
  await ensureSchema();
  try {
    return await chSelect<{ id: string; created_at: string; tables: string; created_by: string }>(
      `SELECT id, created_at, tables, created_by FROM eventscale.backups ORDER BY created_at DESC LIMIT 20`
    );
  } catch {
    return [];
  }
}
