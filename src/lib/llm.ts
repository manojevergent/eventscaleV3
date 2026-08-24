// LLM integration layer. Lets the user connect their own OpenAI-compatible
// LLM endpoints (OpenAI, Azure OpenAI, Anthropic-compatible gateways, Ollama,
// vLLM, OpenRouter, LiteLLM, etc). Credentials are stored encrypted in the
// existing provider_accounts table (provider = "llm") via lib/crypto.

import { randomUUID } from "crypto";
import { chExec, chInsertRows, chSelect } from "@/lib/clickhouse";
import { encryptConfig, decryptConfig } from "@/lib/crypto";

export interface LlmConfig {
  baseUrl: string; // e.g. https://api.openai.com/v1
  apiKey?: string;
  model: string; // e.g. gpt-4o-mini
  temperature?: number;
  maxTokens?: number;
  headers?: Record<string, string>; // extra auth headers for custom gateways
}

export interface LlmAccount {
  id: string;
  name: string;
  config: LlmConfig;
  enabled: boolean;
  status: string;
  lastSyncAt: string | null;
  createdAt: string;
}

interface LlmRow {
  id: string;
  name: string;
  config: string;
  enabled: string | number;
  status: string;
  last_sync_at: string | null;
  created_at: string;
}

const SECRET_KEYS = new Set(["apiKey"]);

function safeJson(s: string): Record<string, unknown> {
  try {
    return JSON.parse(s || "{}");
  } catch {
    return {};
  }
}

function maskConfig(cfg: LlmConfig): LlmConfig {
  const out: Record<string, unknown> = { ...cfg };
  for (const k of SECRET_KEYS) {
    const v = out[k];
    if (typeof v === "string" && v.length > 0) {
      out[k] = v.length > 12 ? v.slice(0, 6) + "••••••" + v.slice(-4) : "••••••";
    }
  }
  return out as unknown as LlmConfig;
}

function parseRow(row: LlmRow): LlmAccount {
  let config = "{}";
  try {
    config = decryptConfig(row.config);
  } catch {
    config = "{}";
  }
  return {
    id: row.id,
    name: row.name,
    config: safeJson(config) as unknown as LlmConfig,
    enabled: Number(row.enabled) === 1,
    status: row.status || "configured",
    lastSyncAt: row.last_sync_at || null,
    createdAt: row.created_at,
  };
}

export async function listLlmAccounts(includeSecrets = false): Promise<LlmAccount[]> {
  try {
    const rows = await chSelect<LlmRow>(
      `SELECT id, name, config, enabled, status, last_sync_at, created_at
       FROM eventscale.provider_accounts FINAL
       WHERE provider = 'llm' AND enabled = 1
       ORDER BY created_at ASC`
    );
    return rows.map((r) => {
      const acc = parseRow(r);
      if (!includeSecrets) acc.config = maskConfig(acc.config);
      return acc;
    });
  } catch (err) {
    console.error("[llm] list failed:", err);
    return [];
  }
}

export async function getLlmAccount(id: string, includeSecrets = false): Promise<LlmAccount | null> {
  try {
    const rows = await chSelect<LlmRow & { provider: string }>(
      `SELECT id, provider, name, config, enabled, status, last_sync_at, created_at
       FROM eventscale.provider_accounts FINAL
       WHERE id = {id:String} LIMIT 1`,
      { id }
    );
    if (!rows.length || rows[0].provider !== "llm") return null;
    const acc = parseRow(rows[0]);
    if (!includeSecrets) acc.config = maskConfig(acc.config);
    return acc;
  } catch (err) {
    console.error("[llm] get failed:", err);
    return null;
  }
}

export async function upsertLlmAccount(input: {
  id?: string;
  name: string;
  config: LlmConfig;
  enabled?: boolean;
  status?: string;
}): Promise<LlmAccount> {
  const id = input.id || "llm_" + randomUUID().replace(/-/g, "").slice(0, 16);
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  const configJson = encryptConfig(JSON.stringify(input.config || {}));
  await chInsertRows("eventscale.provider_accounts", [
    {
      id,
      provider: "llm",
      name: input.name,
      config: configJson,
      enabled: input.enabled === false ? 0 : 1,
      status: input.status || "configured",
      last_sync_at: null,
      created_at: now,
      updated_at: now,
    },
  ]);
  const acc = await getLlmAccount(id, true);
  return acc!;
}

export async function deleteLlmAccount(id: string): Promise<void> {
  await chExec(`ALTER TABLE eventscale.provider_accounts DELETE WHERE id = {id:String} AND provider = 'llm'`, { id });
}

export async function updateLlmStatus(id: string, status: string): Promise<void> {
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  await chExec(
    `INSERT INTO eventscale.provider_accounts
      (id, provider, name, config, enabled, status, last_sync_at, created_at, updated_at)
      SELECT id, provider, name, config, enabled, {status:String}, last_sync_at, created_at, {now:String}
      FROM eventscale.provider_accounts FINAL WHERE id = {id:String}`,
    { status, now, id }
  );
}

// ---------------------------------------------------------------------------
// Chat completion against any OpenAI-compatible endpoint
// ---------------------------------------------------------------------------

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatResult {
  ok: boolean;
  answer: string;
  model?: string;
  error?: string;
}

function normalizeBaseUrl(url: string): string {
  return String(url || "").trim().replace(/\/+$/, "");
}

export async function chatCompletion(
  account: LlmAccount,
  messages: ChatMessage[]
): Promise<ChatResult> {
  const cfg = account.config;
  const base = normalizeBaseUrl(cfg.baseUrl);
  if (!base) return { ok: false, answer: "", error: "Base URL is not configured" };
  if (!cfg.model) return { ok: false, answer: "", error: "Model is not configured" };

  const url = base.endsWith("/chat/completions")
    ? base
    : base.endsWith("/v1")
      ? base + "/chat/completions"
      : base + "/v1/chat/completions";

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(cfg.headers || {}),
  };
  if (cfg.apiKey && !headers.Authorization && !headers["api-key"]) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60_000);

  try {
    const res = await fetch(url, {
      method: "POST",
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model: cfg.model,
        messages,
        temperature: cfg.temperature ?? 0.3,
        max_tokens: cfg.maxTokens ?? 1024,
      }),
    });
    const text = await res.text();
    if (!res.ok) {
      return { ok: false, answer: "", error: `LLM endpoint returned ${res.status}: ${text.slice(0, 400)}` };
    }
    let json: {
      choices?: Array<{ message?: { content?: string } }>;
      model?: string;
      error?: { message?: string };
    };
    try {
      json = JSON.parse(text);
    } catch {
      return { ok: false, answer: "", error: "LLM endpoint returned non-JSON response: " + text.slice(0, 200) };
    }
    if (json.error?.message) {
      return { ok: false, answer: "", error: json.error.message };
    }
    const answer = json.choices?.[0]?.message?.content || "";
    if (!answer) {
      return { ok: false, answer: "", error: "LLM returned an empty response" };
    }
    return { ok: true, answer, model: json.model || cfg.model };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, answer: "", error: msg.includes("aborted") ? "LLM request timed out after 60s" : msg };
  } finally {
    clearTimeout(timeout);
  }
}

// ---------------------------------------------------------------------------
// Test connection: minimal 1-token ping
// ---------------------------------------------------------------------------

export async function testLlmConnection(account: LlmAccount): Promise<ChatResult> {
  return chatCompletion(account, [
    { role: "system", content: "You are a connection test. Reply with exactly: ok" },
    { role: "user", content: "ping" },
  ]);
}
