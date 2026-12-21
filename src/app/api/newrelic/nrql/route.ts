import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { listAccounts } from "@/lib/accounts";
import { runNrql, type NrConfig } from "@/lib/providers/newrelic";

// Run a custom read-only NRQL query against the linked New Relic account(s).
// Pass accountId (or config id) to target one linked account; omit it to run
// against every linked account and return each account's result set.
export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "newrelic.nrql");
  if (guard.denied) return guard.denied;

  try {
    const body = await request.json();
    const nrql = String(body.nrql || "").trim();
    if (!nrql) {
      return NextResponse.json({ ok: false, error: "nrql is required" }, { status: 400 });
    }

    const accounts = await listAccounts(true);
    let nrAccounts = accounts.filter(
      (a) =>
        a.provider === "newrelic" &&
        !a.config?.demo &&
        (a.config as Record<string, unknown>)?.apiKey &&
        (a.config as Record<string, unknown>)?.accountId
    );
    const target = String(body.accountId || "").trim();
    if (target) {
      nrAccounts = nrAccounts.filter(
        (a) =>
          a.id === target ||
          String((a.config as Record<string, unknown>)?.accountId ?? "").trim() === target
      );
    }
    if (!nrAccounts.length) {
      return NextResponse.json(
        { ok: false, error: target ? `No live New Relic account matching ${target}` : "No live New Relic account connected. Add one under Settings → New Relic." },
        { status: 400 }
      );
    }

    const accountsResult = await Promise.all(
      nrAccounts.map(async (acc) => {
        try {
          const results = await runNrql(acc.config as NrConfig, nrql);
          return {
            id: acc.id,
            name: acc.name,
            accountId: String((acc.config as Record<string, unknown>)?.accountId ?? ""),
            region: String((acc.config as Record<string, unknown>)?.region ?? "us"),
            ok: true,
            results,
          };
        } catch (err) {
          return {
            id: acc.id,
            name: acc.name,
            accountId: String((acc.config as Record<string, unknown>)?.accountId ?? ""),
            region: String((acc.config as Record<string, unknown>)?.region ?? "us"),
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            results: [] as Array<Record<string, unknown>>,
          };
        }
      })
    );

    const successful = accountsResult.filter((r) => r.ok);
    if (!successful.length) {
      return NextResponse.json(
        { ok: false, nrql, error: accountsResult.map((r) => `${r.accountId}: ${r.error || "failed"}`).join("; "), accounts: accountsResult },
        { status: 500 }
      );
    }
    return NextResponse.json({
      ok: true,
      nrql,
      results: successful.length === 1 ? successful[0].results : successful.flatMap((r) => r.results),
      accounts: accountsResult,
    });
  } catch (err) {
    console.error("[api/newrelic/nrql] failed:", err);
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
