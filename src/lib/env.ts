// Boot-time environment validation. Server-only: run once at process start so
// a missing secret is caught early instead of failing mid-request. Does not
// throw for optional/integration settings (demo mode stays usable).

export const REQUIRED_ENV: Array<{ key: string; hint: string }> = [
  { key: "NEXTAUTH_SECRET", hint: "Used to sign session JWTs. Generate with: openssl rand -base64 32" },
  { key: "NEXTAUTH_URL", hint: "Public origin of the app, e.g. http://localhost:3000" },
];

export const RECOMMENDED_ENV: Array<{ key: string; hint: string }> = [
  { key: "ENCRYPTION_KEY", hint: "Derived from NEXTAUTH_SECRET if unset; set it to isolate provider-config encryption" },
  { key: "CLICKHOUSE_URL", hint: "Defaults to http://localhost:8123" },
  { key: "REDIS_HOST", hint: "Defaults to localhost (used by queues/workers)" },
  { key: "INITIAL_ADMIN_PASSWORD", hint: "Creates the first admin when the users table is empty (min 12 chars)" },
];

let validated = false;

export function validateEnv(): { missing: string[]; warnings: string[] } {
  if (validated) return { missing: [], warnings: [] };
  validated = true;

  const missing: string[] = [];
  for (const { key, hint } of REQUIRED_ENV) {
    if (!process.env[key]) missing.push(`${key} — ${hint}`);
  }

  const warnings: string[] = [];
  for (const { key, hint } of RECOMMENDED_ENV) {
    if (!process.env[key]) warnings.push(`${key} unset — ${hint}`);
  }

  if (missing.length) {
    console.warn("[env] Missing required environment variables:\n  - " + missing.join("\n  - "));
  }
  if (warnings.length) {
    console.warn("[env] Recommended but missing:\n  - " + warnings.join("\n  - "));
  }
  return { missing, warnings };
}
