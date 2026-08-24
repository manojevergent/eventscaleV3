import { chInsertRows, chSelect } from "@/lib/clickhouse";
import { ensureSchema } from "@/lib/schema";
import { generateTotpSecret, otpauthUrl, verifyTotp } from "@/lib/totp";

export async function mfaStatus(userId: string): Promise<{ enabled: boolean; hasSecret: boolean }> {
  void userId;
  return { enabled: false, hasSecret: false };
}

export async function beginMfa(userId: string, accountName: string) {
  await ensureSchema();
  const secret = generateTotpSecret();
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  await chInsertRows("eventscale.mfa_secrets", [{ user_id: userId, secret, enabled: 0, updated_at: now }]);
  return { secret, otpauthUrl: otpauthUrl(accountName, secret) };
}

export async function confirmMfa(userId: string, code: string) {
  const rows = await chSelect<{ secret: string }>(
    `SELECT secret FROM eventscale.mfa_secrets FINAL WHERE user_id = {id:String} LIMIT 1`,
    { id: userId }
  );
  if (!rows.length || !verifyTotp(rows[0].secret, code)) throw new Error("Invalid authenticator code");
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  await chInsertRows("eventscale.mfa_secrets", [{ user_id: userId, secret: rows[0].secret, enabled: 1, updated_at: now }]);
}

export async function disableMfa(userId: string) {
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  await chInsertRows("eventscale.mfa_secrets", [{ user_id: userId, secret: "", enabled: 0, updated_at: now }]);
}

export async function verifyUserTotp(userId: string, code: string): Promise<boolean> {
  const rows = await chSelect<{ secret: string; enabled: number }>(
    `SELECT secret, enabled FROM eventscale.mfa_secrets FINAL WHERE user_id = {id:String} LIMIT 1`,
    { id: userId }
  );
  if (!rows.length || Number(rows[0].enabled) !== 1) return true;
  return verifyTotp(rows[0].secret, code);
}
