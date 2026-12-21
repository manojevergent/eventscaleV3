import { NextRequest, NextResponse } from "next/server";
import { listAccounts, upsertAccount, deleteAccount } from "@/lib/accounts";
import { requireRole, auditLog } from "@/lib/guard";

// New Relic is NOT a billing/cloud account — it is a traffic telemetry source
// used for event-cost correlation (expected vs received traffic) and NRQL
// queries. It is linked only from Settings (this endpoint).

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "providers.view");
  if (guard.denied) return guard.denied;
  const nr = await findNrAccount();
  if (!nr) return NextResponse.json({ connected: false });
  return NextResponse.json({
    connected: true,
    name: nr.name,
    status: nr.status,
    config: {
      accountId: (nr.config as Record<string, unknown>).accountId ?? "",
      region: (nr.config as Record<string, unknown>).region ?? "us",
    },
    lastSyncAt: nr.lastSyncAt,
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
    if (!apiKey || !accountId) {
      return NextResponse.json({ ok: false, error: "apiKey and accountId are required" }, { status: 400 });
    }

    // One New Relic connection at a time — replace any previous one.
    const existing = await findNrAccount(true);
    if (existing) await deleteAccount(existing.id);

    await upsertAccount({
      provider: "newrelic",
      name: "New Relic (traffic source)",
      config: { apiKey, accountId, region, purpose: "traffic" },
      status: "configured",
    });
    await auditLog({
      actor: guard.role,
      role: guard.role,
      action: "newrelic.connect",
      resource: "/api/newrelic/connection",
      detail: `Linked New Relic account ${accountId} (${region}) as traffic source`,
      ip: request.headers.get("x-forwarded-for") || "",
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[newrelic] connect failed:", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const guard = await requireRole(request, "providers.delete");
  if (guard.denied) return guard.denied;
  const nr = await findNrAccount(true);
  if (nr) {
    await deleteAccount(nr.id);
    await auditLog({
      actor: guard.role,
      role: guard.role,
      action: "newrelic.disconnect",
      resource: "/api/newrelic/connection",
      detail: "Unlinked New Relic traffic source",
      ip: request.headers.get("x-forwarded-for") || "",
    });
  }
  return NextResponse.json({ ok: true });
}

async function findNrAccount(includeSecrets = false) {
  const accounts = await listAccounts(includeSecrets);
  return accounts.find((a) => a.provider === "newrelic") ?? null;
}
