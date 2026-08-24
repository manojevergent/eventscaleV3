import { createHmac, randomUUID, timingSafeEqual } from "crypto";
import { chInsertRows, chSelect } from "@/lib/clickhouse";
import { ensureSchema } from "@/lib/schema";

const PREFIX = "es1.";

function secret(): string {
  const s = process.env.NEXTAUTH_SECRET;
  if (!s) throw new Error("NEXTAUTH_SECRET is required for API tokens");
  return s;
}

function b64url(buf: Buffer | string): string {
  return Buffer.from(buf).toString("base64url");
}

function sign(payload: string): string {
  return createHmac("sha256", secret()).update(payload).digest("base64url");
}

export function issueApiToken(input: { sub: string; role: string; jti: string; expDays?: number }): string {
  const exp = Math.floor(Date.now() / 1000) + (input.expDays || 90) * 86400;
  const payload = b64url(JSON.stringify({ sub: input.sub, role: input.role, jti: input.jti, exp }));
  return PREFIX + payload + "." + sign(payload);
}

export function hashApiToken(token: string): string {
  return createHmac("sha256", secret()).update(token).digest("hex");
}

export function verifyApiTokenSync(token: string): { sub: string; role: string; jti: string } | null {
  if (!token.startsWith(PREFIX)) return null;
  const rest = token.slice(PREFIX.length);
  const dot = rest.lastIndexOf(".");
  if (dot < 0) return null;
  const payload = rest.slice(0, dot);
  const sig = rest.slice(dot + 1);
  const expected = sign(payload);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const json = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { sub: string; role: string; jti: string; exp: number };
    if (!json.exp || json.exp * 1000 < Date.now()) return null;
    if (!json.sub || !json.role || !json.jti) return null;
    return { sub: json.sub, role: json.role, jti: json.jti };
  } catch {
    return null;
  }
}

export async function createStoredApiToken(input: { name: string; role: string; createdBy: string; expDays?: number }) {
  await ensureSchema();
  const jti = "tok_" + randomUUID().replace(/-/g, "").slice(0, 16);
  const token = issueApiToken({ sub: input.createdBy, role: input.role, jti, expDays: input.expDays });
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  const exp = input.expDays ? new Date(Date.now() + input.expDays * 86400000).toISOString().slice(0, 19).replace("T", " ") : null;
  await chInsertRows("eventscale.api_tokens", [
    {
      id: jti,
      name: input.name,
      role: input.role,
      token_hash: hashApiToken(token),
      created_by: input.createdBy,
      expires_at: exp,
      revoked: 0,
      created_at: now,
    },
  ]);
  return { id: jti, token };
}

export async function listApiTokens() {
  await ensureSchema();
  try {
    return await chSelect<{ id: string; name: string; role: string; created_by: string; expires_at: string | null; revoked: number; created_at: string }>(
      `SELECT id, name, role, created_by, expires_at, revoked, created_at FROM eventscale.api_tokens FINAL ORDER BY created_at DESC`
    );
  } catch {
    return [];
  }
}

export async function revokeApiToken(id: string) {
  const rows = await chSelect<Record<string, unknown>>(`SELECT * FROM eventscale.api_tokens FINAL WHERE id = {id:String} LIMIT 1`, { id });
  if (!rows.length) throw new Error("Token not found");
  await chInsertRows("eventscale.api_tokens", [{ ...rows[0], revoked: 1 }]);
}

export async function verifyStoredApiToken(token: string): Promise<{ sub: string; role: string; jti: string } | null> {
  const parsed = verifyApiTokenSync(token);
  if (!parsed) return null;
  try {
    const rows = await chSelect<{ revoked: number; token_hash: string }>(
      `SELECT revoked, token_hash FROM eventscale.api_tokens FINAL WHERE id = {id:String} LIMIT 1`,
      { id: parsed.jti }
    );
    if (!rows.length || Number(rows[0].revoked) === 1) return null;
    if (rows[0].token_hash !== hashApiToken(token)) return null;
    return parsed;
  } catch {
    return null;
  }
}
