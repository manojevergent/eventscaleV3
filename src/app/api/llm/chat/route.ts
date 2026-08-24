import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { chatCompletion, getLlmAccount, listLlmAccounts, type ChatMessage } from "@/lib/llm";
import { clickhouse } from "@/lib/clickhouse";

// POST /api/llm/chat
// Body: { prompt: string, accountId?: string, history?: Array<{role, content}> }
// Routes the prompt to the user's own configured LLM endpoint, grounded with a
// compact live cost-context snapshot from ClickHouse so answers reflect real data.
export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "llm.chat");
  if (guard.denied) return guard.denied;

  try {
    const body = await request.json().catch(() => ({}));
    const prompt = String(body.prompt || "").trim();
    if (!prompt) {
      return NextResponse.json({ ok: false, error: "Prompt is required" }, { status: 400 });
    }

    // Pick the requested account or the first enabled one.
    const accountId = body.accountId ? String(body.accountId) : "";
    const account = accountId
      ? await getLlmAccount(accountId, true)
      : (await listLlmAccounts(true))[0] || null;
    if (!account) {
      return NextResponse.json(
        { ok: false, error: "No LLM integration configured. Add one on the AI Integrations page." },
        { status: 400 }
      );
    }

    // Grounding context: compact live snapshot (kept small to control tokens).
    const [topServices, recentAnomalies, totals] = await Promise.all([
      clickhouse
        .query({
          query: `SELECT service, round(sum(cost_usd), 2) AS c
                  FROM eventscale.resource_cost
                  WHERE timestamp >= now() - INTERVAL 30 DAY
                  GROUP BY service ORDER BY c DESC LIMIT 8`,
          format: "JSONEachRow",
        })
        .then((r) => r.json() as Promise<Array<{ service: string; c: string }>>)
        .catch(() => []),
      clickhouse
        .query({
          query: `SELECT customer_name, event_type, severity, summary, incremental_cost
                  FROM eventscale.detected_events FINAL
                  ORDER BY started_at DESC LIMIT 5`,
          format: "JSONEachRow",
        })
        .then((r) => r.json() as Promise<Array<Record<string, string>>>)
        .catch(() => []),
      clickhouse
        .query({
          query: `SELECT round(sum(cost_usd), 2) AS total_30d,
                         round(sumIf(cost_usd, timestamp >= now() - INTERVAL 7 DAY), 2) AS total_7d
                  FROM eventscale.resource_cost
                  WHERE timestamp >= now() - INTERVAL 30 DAY`,
          format: "JSONEachRow",
        })
        .then((r) => r.json() as Promise<Array<{ total_30d: string; total_7d: string }>>)
        .catch(() => []),
    ]);

    const contextParts: string[] = [];
    if (totals[0]) {
      contextParts.push(
        `Total spend: $${totals[0].total_30d || 0} last 30 days, $${totals[0].total_7d || 0} last 7 days.`
      );
    }
    if (topServices.length) {
      contextParts.push(
        "Top services (30d): " + topServices.map((r) => `${r.service} ($${r.c})`).join(", ") + "."
      );
    }
    if (recentAnomalies.length) {
      contextParts.push(
        "Recent detected events: " +
          recentAnomalies
            .map(
              (a) =>
                `${a.event_type} (${a.severity}) on ${a.customer_name || "Platform"}: ${a.summary} [+$${a.incremental_cost}]`
            )
            .join(" | ") +
          "."
      );
    }
    const grounding =
      contextParts.length > 0
        ? `Live EventScale data snapshot (use this as ground truth; do not invent figures):\n${contextParts.join("\n")}`
        : "No live cost data is currently available in ClickHouse. Say so rather than inventing figures.";

    const history: ChatMessage[] = Array.isArray(body.history)
      ? body.history
          .filter((m: { role?: string; content?: string }) => m && (m.role === "user" || m.role === "assistant") && m.content)
          .slice(-8)
          .map((m: { role: "user" | "assistant"; content: string }) => ({ role: m.role, content: String(m.content).slice(0, 4000) }))
      : [];

    const messages: ChatMessage[] = [
      {
        role: "system",
        content:
          "You are the EventScale FinOps analyst. You answer questions about cloud cost, events, capacity and customers " +
          "using ONLY the live data snapshot provided. Be concise, use bullet points and exact figures from the snapshot. " +
          "If the snapshot lacks the data needed, say what is missing instead of guessing.\n\n" +
          grounding,
      },
      ...history,
      { role: "user", content: prompt.slice(0, 8000) },
    ];

    const result = await chatCompletion(account, messages);
    return NextResponse.json({
      ok: result.ok,
      answer: result.answer,
      model: result.model,
      error: result.error,
      account: { id: account.id, name: account.name },
      grounded: contextParts.length > 0,
      generatedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error("[api/llm/chat] failed:", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
