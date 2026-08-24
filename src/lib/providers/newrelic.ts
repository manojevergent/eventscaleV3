// New Relic integration via NerdGraph GraphQL (plain fetch, no SDK).
// Demo fallback when no API key is configured.

import { genNrEntities, genNrCustomers, NrEntity } from "@/lib/mock";

export interface NrConfig {
  demo?: boolean;
  apiKey?: string;
  accountId?: string;
  region?: "us" | "eu";
  baseUrl?: string;
}

export function isNrConfigured(config: NrConfig): boolean {
  return !config?.demo && !!(config?.apiKey && config?.accountId);
}

const NR_BASE: Record<string, string> = {
  us: "https://api.newrelic.com/graphql",
  eu: "https://api.eu.newrelic.com/graphql",
};

// baseUrl is admin-configurable; pin it to the two known NerdGraph endpoints
// to prevent the server from POSTing the API key to an attacker-chosen host.
function resolveNrBase(config: NrConfig): string {
  if (config.baseUrl) {
    if (Object.values(NR_BASE).includes(config.baseUrl)) return config.baseUrl;
    console.warn("[newrelic] ignoring unsupported baseUrl:", config.baseUrl);
  }
  return NR_BASE[config.region || "us"];
}

async function nerdGraph<T>(config: NrConfig, query: string, variables: Record<string, unknown>): Promise<T> {
  const base = resolveNrBase(config);
  const res = await fetch(base, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "API-Key": config.apiKey!,
    },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (json.errors) throw new Error(json.errors[0]?.message || "NerdGraph error");
  return json.data as T;
}

export async function listNrEntities(config: NrConfig): Promise<NrEntity[]> {
  if (!isNrConfigured(config)) {
    return genNrEntities(config.accountId || "nr-demo");
  }
  try {
    const data = await nerdGraph<{
      actor: {
        account: { nrql: { results: Array<Record<string, unknown>> } };
      };
    }>(
      config,
      `query($account: Int!) {
        actor { account(id: $account) {
          nrql(query: "SELECT average(duration) AS avgDurationMs, rate(count(*), 1 minute) AS throughput, percentage(count(*), WHERE error IS true) AS errorRate FROM Transaction FACET appName SINCE 1 day ago LIMIT 50") { results }
        } }
      }`,
      { account: Number(config.accountId) }
    );
    const results = data.actor?.account?.nrql?.results || [];
    if (!results.length) return [];
    const region = config.region === "eu" ? "eu-central-1" : "us-east-1";
    return results.map((r, i) => {
      const facet = Array.isArray(r.facet) ? r.facet[0] : r.facet;
      const name = String(r.appName || facet || `app-${i}`);
      return {
        id: String(r.entityGuid || r.guid || `nr-${i}-${name}`),
        name,
        appName: name,
        language: String(r.language || "unknown"),
        region,
        apdex: Number(r.apdexScore || r.apdex || 0),
        throughput: Number(r.throughput || 0),
        avgDurationMs: Number(r.avgDurationMs || r.duration || 0),
        errorRate: Number(r.errorRate || 0),
        entityType: "APPLICATION",
      };
    });
  } catch (err) {
    console.error("[newrelic] NerdGraph failed:", err);
    return [];
  }
}

export async function listNrAccounts(config: NrConfig): Promise<Array<{ id: string; name: string }>> {
  if (!isNrConfigured(config)) return [];
  try {
    const data = await nerdGraph<{ actor: { accounts: Array<{ id: number; name: string }> } }>(
      config,
      "query { actor { accounts { id name } } }",
      {}
    );
    return (data.actor.accounts || []).map((a) => ({ id: String(a.id), name: a.name }));
  } catch (err) {
    console.error("[newrelic] list accounts failed:", err);
    return [];
  }
}

// Run an arbitrary read-only NRQL query against the configured account.
// Guarded: only SELECT/WITH clauses are allowed so stored API keys can't be
// used for mutations, and the query is interpolated as a GraphQL variable
// (never string-concatenated into the query document).
export async function runNrql(config: NrConfig, nrql: string): Promise<Array<Record<string, unknown>>> {
  if (!isNrConfigured(config)) throw new Error("New Relic is not configured (missing API key / account id)");
  const trimmed = nrql.trim().replace(/;+\s*$/, "");
  if (!/^(select|with)\b/i.test(trimmed)) {
    throw new Error("Only SELECT/WITH NRQL queries are allowed");
  }
  const data = await nerdGraph<{
    actor: { account: { nrql: { results: Array<Record<string, unknown>> } } };
  }>(
    config,
    `query($account: Int!, $query: Nrql!) {
      actor { account(id: $account) { nrql(query: $query) { results } } }
    }`,
    { account: Number(config.accountId), query: trimmed }
  );
  return data.actor?.account?.nrql?.results || [];
}

export function nrCustomers(): string[] {
  return genNrCustomers();
}

export async function testNrConnection(config: NrConfig): Promise<{ ok: boolean; detail: string }> {
  if (!isNrConfigured(config)) {
    return { ok: true, detail: "Demo connection (no API key) — showing simulated data." };
  }
  try {
    const accounts = await listNrAccounts(config);
    return accounts.length
      ? { ok: true, detail: `Connected — ${accounts.length} sub-account(s) found.` }
      : { ok: false, detail: "Connected but no accounts returned." };
  } catch (err) {
    return { ok: false, detail: String(err) };
  }
}
