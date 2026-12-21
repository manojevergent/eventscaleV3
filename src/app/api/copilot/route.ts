import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { clickhouse } from "@/lib/clickhouse";
import { isMockEnabled } from "@/lib/mock-mode";
import { focusHasData } from "@/lib/focus";

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "capacity-planner.view");
  if (guard.denied) return guard.denied;

  try {
    const body = await request.json();
    const prompt = String(body.prompt || "").trim();
    if (!prompt) {
      return NextResponse.json({ ok: false, error: "Prompt is required" }, { status: 400 });
    }

    const citations: Array<{ source: string; detail: string }> = [];
    const res = await clickhouse.query({
      query: `SELECT service, sum(cost_usd) AS c FROM eventscale.resource_cost WHERE timestamp >= now() - INTERVAL 7 DAY GROUP BY service ORDER BY c DESC LIMIT 5`,
      format: "JSONEachRow",
    });
    const rows = (await res.json()) as Array<{ service: string; c: string }>;
    const top = rows.map((r) => `${r.service} ($${Math.round(Number(r.c))})`).join(", ");
    if (rows.length) citations.push({ source: "resource_cost", detail: "Last 7 days by service" });

    let focusNote = "";
    if (await focusHasData()) {
      const focus = await clickhouse.query({
        query: `SELECT service_name, sum(effective_cost) AS c FROM eventscale.focus_line_items WHERE charge_period_start >= now() - INTERVAL 30 DAY GROUP BY service_name ORDER BY c DESC LIMIT 5`,
        format: "JSONEachRow",
      });
      const frows = (await focus.json()) as Array<{ service_name: string; c: string }>;
      if (frows.length) {
        focusNote = " FOCUS/CUR bill (30d): " + frows.map((r) => `${r.service_name} ($${Math.round(Number(r.c))})`).join(", ") + ".";
        citations.push({ source: "focus_line_items", detail: "FOCUS/CUR billed cost last 30 days" });
      }
    }

    let answer: string;
    if (rows.length === 0 && !focusNote) {
      answer = isMockEnabled()
        ? "No cost ledger rows yet. Connect a live provider or ingest a FOCUS/CUR CSV — I will not invent spend figures."
        : "No live cost data in ClickHouse. Connect a provider, ingest FOCUS/CUR, and run a scan; mock data has been disabled.";
    } else {
      answer = (rows.length ? `Based on the ClickHouse cost ledger for the last 7 days, top services by spend: ${top}.` : "No resource_cost rows.") + focusNote;
    }

    return NextResponse.json({
      ok: true,
      prompt,
      answer,
      citations,
      generatedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error("[api/copilot] failed:", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
