import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { listAccounts } from "@/lib/accounts";
import { runNrql, type NrConfig } from "@/lib/providers/newrelic";

// Run a custom read-only NRQL query against the connected New Relic account.
// Used by the calendar/event-cost correlation for real customer traffic data.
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
    const nrAccount = accounts.find((a) => a.provider === "newrelic" && !a.config?.demo);
    if (!nrAccount) {
      return NextResponse.json(
        { ok: false, error: "No live New Relic account connected. Add one under Settings → Provider accounts." },
        { status: 400 }
      );
    }

    const results = await runNrql(nrAccount.config as NrConfig, nrql);
    return NextResponse.json({ ok: true, nrql, results });
  } catch (err) {
    console.error("[api/newrelic/nrql] failed:", err);
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
