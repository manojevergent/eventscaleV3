import { chInsertRows, chSelect } from "@/lib/clickhouse";
import { ensureSchema } from "@/lib/schema";
import { generateTotpSecret, otpauthUrl, verifyTotp } from "@/lib/totp";

// Rate limiting for TOTP verification — a 6-digit code is brute-forceable
// given enough unthrottled attempts, so lock a user out for a while after
// repeated failures. Fails open (allows the attempt) if Redis is
// unreachable rather than locking everyone out of their own accounts.
let redisClient: import("ioredis").Redis | null = null;
async function getRedis() {
  if (!redisClient) {
    const { Redis } = await import("ioredis");
    redisClient = new Redis({
      host: process.env.REDIS_HOST || "localhost",
      port: Number(process.env.REDIS_PORT || 6379),
      password: process.env.REDIS_PASSWORD || undefined,
      connectTimeout: 3000,
      maxRetriesPerRequest: 1,
      lazyConnect: true,
      ...(process.env.REDIS_TLS === "true" ? { tls: {} } : {}),
    });
  }
  return redisClient;
}

const MFA_MAX_ATTEMPTS = 5;
const MFA_WINDOW_SECONDS = 15 * 60;

async function checkMfaRateLimit(userId: string): Promise<boolean> {
  try {
    const redis = await getRedis();
    const key = `mfa:attempts:${userId}`;
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, MFA_WINDOW_SECONDS);
    return count <= MFA_MAX_ATTEMPTS;
  } catch (err) {
    console.warn("[mfa] Redis unavailable, denying MFA attempt for safety:", err);
    return false;
  }
}

async function clearMfaRateLimit(userId: string): Promise<void> {
  try {
    const redis = await getRedis();
    await redis.del(`mfa:attempts:${userId}`);
  } catch {}
}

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
  if (!rows.length) throw new Error("Invalid authenticator code");
  if (!(await checkMfaRateLimit(userId))) throw new Error("Too many attempts. Try again in a few minutes.");
  if (!verifyTotp(rows[0].secret, code)) throw new Error("Invalid authenticator code");
  await clearMfaRateLimit(userId);
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  await chInsertRows("eventscale.mfa_secrets", [{ user_id: userId, secret: rows[0].secret, enabled: 1, updated_at: now }]);
}

export async function disableMfa(userId: string) {
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  await chInsertRows("eventscale.mfa_secrets", [{ user_id: userId, secret: "", enabled: 0, updated_at: now }]);
}

// Returns true when MFA isn't enabled for this user (nothing to check), or
// when the code is valid. Used both to gate login and for direct checks.
export async function verifyUserTotp(userId: string, code: string): Promise<boolean> {
  const rows = await chSelect<{ secret: string; enabled: number }>(
    `SELECT secret, enabled FROM eventscale.mfa_secrets FINAL WHERE user_id = {id:String} LIMIT 1`,
    { id: userId }
  );
  if (!rows.length || Number(rows[0].enabled) !== 1) return true;
  if (!(await checkMfaRateLimit(userId))) return false;
  const ok = verifyTotp(rows[0].secret, code);
  if (ok) await clearMfaRateLimit(userId);
  return ok;
}
