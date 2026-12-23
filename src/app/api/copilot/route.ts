import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { askAwsFinOpsCopilot, getAwsCopilotStatus } from "@/lib/aws-finops-copilot";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "capacity-planner.view");
  if (guard.denied) return guard.denied;

  try {
    const status = await getAwsCopilotStatus();
    return NextResponse.json({ ok: true, ...status });
  } catch (err) {
    console.error("[api/copilot] status failed:", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "capacity-planner.view");
  if (guard.denied) return guard.denied;

  try {
    const body = await request.json();
    const prompt = String(body.prompt || "").trim();
    if (!prompt) {
      return NextResponse.json({ ok: false, error: "Prompt is required" }, { status: 400 });
    }

    const result = await askAwsFinOpsCopilot(prompt);
    return NextResponse.json({
      ok: true,
      prompt,
      answer: result.answer,
      citations: result.citations,
      engine: result.engine,
      model: result.model,
      region: result.region,
      configured: result.configured,
      note: result.note,
      generatedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error("[api/copilot] failed:", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
