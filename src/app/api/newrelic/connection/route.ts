import { NextRequest, NextResponse } from "next/server";
import { listAccounts, upsertAccount, deleteAccount } from "@/lib/accounts";
import { requireRole, auditLog } from "@/lib/guard";
import { getNewRelicDiscoveredAccounts, type DiscoveredNewRelicAccount } from "@/lib/newrelic-live-traffic";

// New Relic accounts are traffic telemetry sources, not cloud billing accounts.
// Multiple New Relic accounts can be linked; settings lists and removes each
// one individually, and live traffic queries combine all linked accounts.

interface PublicNrAccount {
  id: string;
  name: string;
  status: string;
  accountId: string;
  region: string;
  lastSyncAt: string | null;
}

async function listNrAccounts(): Promise<PublicNrAccount[]> {
  const accounts = await listAccounts(false);
  return accounts
    .filter((a) => a.provider === "newrelic" && !a.config?.demo)
    .map((a) => ({
      id: a.id,
      name: a.name,
      status: a.status,
      accountId: String(a.config?.accountId ?? ""),
      region: String(a.config?.region ?? "us"),
      lastSyncAt: a.lastSyncAt,
    }));
}

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "providers.view");
  if (guard.denied) return guard.denied;
  const accounts = await listNrAccounts();
  const first = accounts[0];
  let subAccounts: DiscoveredNewRelicAccount[] = [];
  let customerAccountMappings: Record<string, string[]> = {};
  if (accounts.length) {
    try {
      const discovery = await getNewRelicDiscoveredAccounts();
      subAccounts = discovery.subAccounts;
      customerAccountMappings = discovery.explicitMappings;
    } catch (err) {
      console.warn("[newrelic] sub-account discovery failed:", err);
    }
  }
  return NextResponse.json({
    connected: accounts.length > 0,
    accounts,
    subAccounts,
    customerAccountMappings,
    // Legacy single-account fields kept for callers that still read them.
    name: first?.name,
    status: first?.status,
    config: first ? { accountId: first.accountId, region: first.region } : undefined,
    lastSyncAt: first?.lastSyncAt ?? null,
  });
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "providers.create");
  if (guard.denied) return guard.denied;
  try {
    const body = await request.json().catch(() => ({}));
    const apiKey = String(body.apiKey || "").trim();
    const accountId = String(body.accountId || "").trim();
    const region = String(body.region || "us").trim().toLowerCase() === "eu" ? "eu" : "us";
    const requestedName = String(body.name || "").trim();
    if (!apiKey || !accountId) {
      return NextResponse.json({ ok: false, error: "apiKey and accountId are required" }, { status: 400 });
    }

    // Re-adding the same accountId + region updates that entry rather than
    // creating a duplicate; different account IDs/regions are kept as separate
    // linked traffic sources.
    const existingAll = await listAccounts(true);
    const existing = existingAll.find(
      (a) =>
        a.provider === "newrelic" &&
        String((a.config as Record<string, unknown>)?.accountId ?? "").trim() === accountId &&
        String((a.config as Record<string, unknown>)?.region ?? "us").toLowerCase() === region
    );

    const name = requestedName || existing?.name || `New Relic ${accountId}`;
    const account = await upsertAccount({
      id: existing?.id,
      provider: "newrelic",
      name,
      config: { apiKey, accountId, region, purpose: "traffic" },
      status: "configured",
    });
    await auditLog({
      actor: guard.name || guard.role,
      role: guard.role,
      action: "newrelic.connect",
      resource: "/api/newrelic/connection",
      detail: `Linked New Relic account ${accountId} (${region}) as traffic source`,
      ip: request.headers.get("x-forwarded-for") || "",
    });
    const accounts = await listNrAccounts();
    const saved = accounts.find((a) => a.id === account.id);
    return NextResponse.json({ ok: true, account: saved, accounts });
  } catch (err) {
    console.error("[newrelic] connect failed:", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const guard = await requireRole(request, "providers.delete");
  if (guard.denied) return guard.denied;
  try {
    const id = request.nextUrl.searchParams.get("id") || "";
    const all = await listAccounts(false);
    const targets = all.filter(
      (a) => a.provider === "newrelic" && (id ? a.id === id : true)
    );
    if (id && targets.length === 0) {
      return NextResponse.json({ ok: false, error: "New Relic account not found" }, { status: 404 });
    }
    for (const acc of targets) await deleteAccount(acc.id);
    if (targets.length) {
      await auditLog({
        actor: guard.name || guard.role,
        role: guard.role,
        action: "newrelic.disconnect",
        resource: "/api/newrelic/connection",
        detail: id
          ? `Unlinked New Relic account ${id}`
          : `Unlinked ${targets.length} New Relic account(s)`,
        ip: request.headers.get("x-forwarded-for") || "",
      });
    }
    return NextResponse.json({ ok: true, deleted: targets.length, accounts: await listNrAccounts() });
  } catch (err) {
    console.error("[newrelic] disconnect failed:", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
