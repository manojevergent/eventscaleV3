import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { upsertAccount, listAccounts, deleteAccount } from "@/lib/accounts";
import { isSsrfSafeUrl, assertHttpsUrl } from "@/lib/ssrf";

const INTEGRATION_DEFS: Record<string, { name: string; fields: string[]; hint: string; urlField?: string }> = {
  slack: { name: "Slack", fields: ["webhook_url", "channel"], urlField: "webhook_url", hint: "Post alerts to a Slack channel via incoming webhook." },
  email: { name: "Email", fields: ["to"], hint: "Send alert digest emails to a recipient list." },
  pagerduty: { name: "PagerDuty", fields: ["routing_key"], hint: "Events API v2 routing key for incident pages." },
  webhook: { name: "Generic Webhook", fields: ["url", "secret"], urlField: "url", hint: "POST JSON payloads to any endpoint." },
};

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "integrations.view");
  if (guard.denied) return guard.denied;
  const accounts = await listAccounts(false);
  const integrations = Object.entries(INTEGRATION_DEFS).map(([key, def]) => {
    const stored = accounts.find((a) => a.provider === "integration:" + key);
    const config = stored?.config || {};
    return {
      id: key,
      name: def.name,
      description: def.hint,
      fields: def.fields,
      connected: stored?.status === "connected" || Boolean(config[def.fields[0]]),
      configuredAt: stored?.createdAt || null,
      config: maskFields(config),
    };
  });
  return NextResponse.json({ integrations });
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "integrations.update");
  if (guard.denied) return guard.denied;
  const body = await request.json().catch(() => ({}));
  const { id, config } = body;
  if (!id || !INTEGRATION_DEFS[id]) {
    return NextResponse.json({ ok: false, error: "Unknown integration id" }, { status: 400 });
  }
  const def = INTEGRATION_DEFS[id];
  const missing = def.fields.filter((f) => !config?.[f]);
  if (missing.length > 0) {
    return NextResponse.json({ ok: false, error: `Missing fields: ${missing.join(", ")}` }, { status: 400 });
  }
  if (def.urlField) {
    const raw = String(config[def.urlField] || "");
    const httpsCheck = assertHttpsUrl(raw);
    if (!httpsCheck.ok) {
      return NextResponse.json({ ok: false, error: `${def.urlField}: ${httpsCheck.reason}` }, { status: 400 });
    }
    const ssrfCheck = await isSsrfSafeUrl(raw);
    if (!ssrfCheck.ok) {
      return NextResponse.json({ ok: false, error: `${def.urlField}: ${ssrfCheck.reason}` }, { status: 400 });
    }
  }
  const existing = (await listAccounts(false)).find((a) => a.provider === "integration:" + id);
  await upsertAccount({
    id: existing?.id,
    name: def.name,
    provider: "integration:" + id,
    config: { ...config, integrationId: id },
    status: "connected",
  });
  return NextResponse.json({ ok: true, id });
}

export async function DELETE(request: NextRequest) {
  const guard = await requireRole(request, "integrations.update");
  if (guard.denied) return guard.denied;
  const id = request.nextUrl.searchParams.get("id");
  if (!id || !INTEGRATION_DEFS[id]) {
    return NextResponse.json({ ok: false, error: "Unknown integration id" }, { status: 400 });
  }
  const accounts = await listAccounts(false);
  const match = accounts.find((a) => a.provider === "integration:" + id);
  if (match) await deleteAccount(match.id);
  return NextResponse.json({ ok: true });
}

function maskFields(config: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(config || {})) {
    out[k] = /(key|secret|token|url)/i.test(k) && typeof v === "string" ? "••••••••" : v;
  }
  return out;
}
