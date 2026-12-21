// Users backed by the ClickHouse `users` table. Passwords are bcrypt-hashed
// at rest. An empty database can be bootstrapped with INITIAL_ADMIN_PASSWORD.

import bcrypt from "bcryptjs";
import { randomUUID } from "crypto";
import { chExec, chInsertRows, chSelect } from "@/lib/clickhouse";

export interface AppUser {
  id: string;
  name: string;
  passwordHash: string;
  role: string;
  label?: string;
}

export async function ensureBootstrapAdmin(): Promise<void> {
  try {
    const existing = await listUsers();
    if (existing.length > 0) return;
    const password = process.env.INITIAL_ADMIN_PASSWORD || "";
    if (password.length < 12) {
      console.warn("[users] no users in database. Set INITIAL_ADMIN_PASSWORD (min 12 chars) to create the first admin.");
      return;
    }
    await createUser({ name: "admin", password, role: "admin", label: "Platform Admin" });
  } catch (err) {
    console.error("[users] bootstrap admin failed:", err);
  }
}

export async function createUser(input: { name: string; password: string; role: string; label?: string }): Promise<AppUser> {
  if (input.password.length < 8) {
    throw new Error("Password must be at least 8 characters");
  }
  const id = "usr_" + randomUUID().replace(/-/g, "").slice(0, 20);
  const passwordHash = await bcrypt.hash(input.password, 10);
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  await chInsertRows("eventscale.users", [
    {
      id,
      name: input.name,
      password_hash: passwordHash,
      role: input.role,
      label: input.label || "",
      created_at: now,
      updated_at: now,
    },
  ]);
  return { id, name: input.name, passwordHash, role: input.role, label: input.label };
}

export async function findUserByName(name: string): Promise<AppUser | null> {
  try {
    const rows = await chSelect<{ id: string; name: string; password_hash: string; role: string; label: string }>(
      `SELECT id, name, password_hash, role, label
        FROM eventscale.users FINAL WHERE name = {name:String} LIMIT 1`,
      { name }
    );
    if (!rows.length) return null;
    return { id: rows[0].id, name: rows[0].name, passwordHash: rows[0].password_hash, role: rows[0].role, label: rows[0].label };
  } catch (err) {
    console.error("[users] find failed:", err);
    return null;
  }
}

export async function listUsers(): Promise<AppUser[]> {
  try {
    const rows = await chSelect<{ id: string; name: string; password_hash: string; role: string; label: string }>(
      `SELECT id, name, password_hash, role, label FROM eventscale.users FINAL ORDER BY created_at ASC`
    );
    return rows.map((r) => ({ id: r.id, name: r.name, passwordHash: r.password_hash, role: r.role, label: r.label }));
  } catch (err) {
    console.error("[users] list failed:", err);
    return [];
  }
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  if (!hash) return false;
  try {
    return await bcrypt.compare(plain, hash);
  } catch {
    return false;
  }
}

export async function deleteUser(id: string): Promise<void> {
  await chExec(`ALTER TABLE eventscale.users DELETE WHERE id = {id:String}`, { id });
}

export async function updatePassword(id: string, password: string): Promise<void> {
  if (password.length < 8) throw new Error("Password must be at least 8 characters");
  const rows = await chSelect<{ id: string; name: string; role: string; label: string; created_at: string }>(
    `SELECT id, name, role, label, created_at FROM eventscale.users FINAL WHERE id = {id:String} LIMIT 1`,
    { id }
  );
  if (!rows.length) throw new Error("User not found");
  const passwordHash = await bcrypt.hash(password, 10);
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  await chInsertRows("eventscale.users", [
    {
      id: rows[0].id,
      name: rows[0].name,
      password_hash: passwordHash,
      role: rows[0].role,
      label: rows[0].label,
      created_at: rows[0].created_at,
      updated_at: now,
    },
  ]);
}
