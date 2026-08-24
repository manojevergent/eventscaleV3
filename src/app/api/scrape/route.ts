import { NextRequest, NextResponse } from "next/server";
import { triggerScrape, scrapeAll } from "@/lib/scraper";
import { requireRole, auditLog } from "@/lib/guard";

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "scrape.run");
  if (guard.denied) return guard.denied;
  try {
    const body = await request.json().catch(() => ({}));
    if (body.all) {
      const results = await scrapeAll();
      await auditLog({
        actor: guard.role,
        role: guard.role,
        action: "scrape.run",
        resource: "/api/scrape",
        detail: "Full scrape of " + results.length + " account(s)",
        ip: request.headers.get("x-forwarded-for") || "",
      });
      return NextResponse.json({ ok: true, results });
    }
    if (!body.accountId) {
      return NextResponse.json({ ok: false, error: "accountId is required" }, { status: 400 });
    }
    const summary = await triggerScrape(String(body.accountId));
    await auditLog({
      actor: guard.role,
      role: guard.role,
      action: "scrape.run",
      resource: "/api/scrape",
      detail: "Scrape " + String(body.accountId) + " -> " + summary.status,
      ip: request.headers.get("x-forwarded-for") || "",
    });
    return NextResponse.json({ ok: summary.status !== "error", summary });
  } catch (err) {
    console.error("[scrape] failed:", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
