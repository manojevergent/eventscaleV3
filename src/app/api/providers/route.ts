import { NextRequest, NextResponse } from "next/server";
import { listAccounts, upsertAccount, deleteAccount, ProviderType } from "@/lib/accounts";
import { requireRole, auditLog } from "@/lib/guard";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "providers.view");
  if (guard.denied) return guard.denied;
  const all = await listAccounts(false);
  // Cloud/billing accounts only. New Relic is a traffic source (linked under
  // Settings) and integration:* rows are notification channels (Integrations page).
  const accounts = all.filter((a) => a.provider !== "newrelic" && !a.provider.startsWith("integration:"));
  return NextResponse.json({ accounts });
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "providers.create");
  if (guard.denied) return guard.denied;
  try {
    const body = await request.json();
    const provider = (body.provider || "").toLowerCase();
    if (!["aws", "gcp", "azure"].includes(provider)) {
      return NextResponse.json(
        { ok: false, error: "provider must be aws, gcp or azure. New Relic is linked under Settings → New Relic (traffic source)." },
        { status: 400 },
      );
    }
    const name = String(body.name || "").trim();
    if (!name) {
      return NextResponse.json({ ok: false, error: "name is required" }, { status: 400 });
    }

    const config: Record<string, unknown> = { ...(body.config || {}) };
    delete config.demo;

    const account = await upsertAccount({
      provider: provider as ProviderType,
      name,
      config,
      enabled: body.enabled !== false,
      status: "configured",
    });

    // Fire an initial scrape/discovery so the account immediately shows assets.
    void discoverNow(account.id);

    return NextResponse.json({ ok: true, account });
  } catch (err) {
    console.error("[providers] create failed:", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const guard = await requireRole(request, "providers.delete");
  if (guard.denied) return guard.denied;
  const id = request.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ ok: false, error: "id required" }, { status: 400 });
  await deleteAccount(id);
  await auditLog({
    actor: guard.role,
    role: guard.role,
    action: "providers.delete",
    resource: "/api/providers",
    detail: "Deleted provider account " + id,
    ip: request.headers.get("x-forwarded-for") || "",
  });
  return NextResponse.json({ ok: true });
}

async function discoverNow(id: string) {
  try {
    const { triggerScrape } = await import("@/lib/scraper");
    await triggerScrape(id);
  } catch {}
  try {
    const { getAccount } = await import("@/lib/accounts");
    const { syncCapacityForAccount } = await import("@/lib/aws-capacity");
    const account = await getAccount(id, true);
    if (account?.provider === "aws") {
      await syncCapacityForAccount(account.config);
    }
  } catch {}
}

