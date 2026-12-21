// At-rest encryption for provider credentials stored in ClickHouse.
//
// Config blobs (AWS keys, GCP service accounts, New Relic API keys) are
// encrypted with AES-256-GCM before INSERT and decrypted only when a
// server-side caller needs the real value. The key is HKDF-derived from
// ENCRYPTION_KEY (preferred) or NEXTAUTH_SECRET, so the two secrets stay
// independent when ENCRYPTION_KEY is set. Blobs encrypted under the legacy
// sha256 derivation are still readable (best-effort fallback) but never
// written going forward.

import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "crypto";

const ALGO = "aes-256-gcm";
const PREFIX = "enc:v1:";
const IV_LEN = 12;
const TAG_LEN = 16;
const KDF_SALT = "eventscale-config-encryption-v1";
const KDF_INFO = "aes-256-gcm-key";
const KEY_LEN = 32;

function keyMaterial(): Buffer {
  const secret = process.env.ENCRYPTION_KEY || process.env.NEXTAUTH_SECRET;
  if (!secret) {
    throw new Error("[crypto] ENCRYPTION_KEY/NEXTAUTH_SECRET is not set — cannot encrypt/decrypt provider config");
  }
  return Buffer.from(hkdfSync("sha256", secret, KDF_SALT, KDF_INFO, KEY_LEN));
}

function legacyKeyMaterial(): Buffer | null {
  const secret = process.env.ENCRYPTION_KEY || process.env.NEXTAUTH_SECRET;
  if (!secret) return null;
  return createHash("sha256").update(secret).digest();
}

function decryptWithKey(key: Buffer, iv: Buffer, tag: Buffer, data: Buffer): string {
  const decipher = createDecipheriv(ALGO, key, iv, { authTagLength: TAG_LEN });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}

export function encryptConfig(plaintext: string): string {
  const key = keyMaterial();
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv(ALGO, key, iv, { authTagLength: TAG_LEN });
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return PREFIX + Buffer.concat([iv, tag, enc]).toString("base64");
}

export function decryptConfig(stored: string): string {
  if (!stored || !stored.startsWith(PREFIX)) return stored;
  const raw = Buffer.from(stored.slice(PREFIX.length), "base64");
  if (raw.length < IV_LEN + TAG_LEN) {
    throw new Error("[crypto] stored blob is too short — corrupt value");
  }
  const iv = raw.subarray(0, IV_LEN);
  const tag = raw.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const data = raw.subarray(IV_LEN + TAG_LEN);

  try {
    return decryptWithKey(keyMaterial(), iv, tag, data);
  } catch {
    const legacy = legacyKeyMaterial();
    if (legacy) {
      try {
        return decryptWithKey(legacy, iv, tag, data);
      } catch {
        throw new Error("[crypto] decrypt failed — ENCRYPTION_KEY changed or blob corrupt");
      }
    }
    throw new Error("[crypto] decrypt failed — ENCRYPTION_KEY changed or blob corrupt");
  }
}

export function isEncrypted(stored: string): boolean {
  return !!stored && stored.startsWith(PREFIX);
}
