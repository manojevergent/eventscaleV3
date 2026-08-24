import { NextRequest, NextResponse } from "next/server";
import { requireRole, auditLog } from "@/lib/guard";
import {
  deleteLlmAccount,
  getLlmAccount,
  listLlmAccounts,
  testLlmConnection,
  updateLlmStatus,
  upsertLlmAccount,
  type LlmConfig,
} from "@/lib/llm";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "llm.view");
  if (guard.denied) return guard.denied;
  const id = request.nextUrl.searchParams.get("id");
  if (id) {
    const acc = await getLlmAccount(id);
    if (!acc) return NextResponse.json({ ok: false, error: "Not found" }, { status: 404 });
    return NextResponse.json({ ok: true, account: acc });
  }
  return NextResponse.json({ ok: true, accounts: await listLlmAccounts() });
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "llm.update");
  if (guard.denied) return guard.denied;

  try {
    const body = await request.json().catch(() => ({}));
    const op = String(body.op || "save");

    if (op === "test") {
      const id = String(body.id || "");
      const acc = await getLlmAccount(id, true);
      if (!acc) return NextResponse.json({ ok: false, error: "Account not found" }, { status: 404 });
      const result = await testLlmConnection(acc);
      await updateLlmStatus(id, result.ok ? "connected" : "error");
      return NextResponse.json({ ok: result.ok, answer: result.answer?.slice(0, 200), error: result.error, model: result.model });
    }

    // save (create or update)
    const name = String(body.name || "").trim();
    if (!name) return NextResponse.json({ ok: false, error: "Name is required" }, { status: 400 });

    const existing = body.id ? await getLlmAccount(String(body.id), true) : null;
    const incoming = (body.config || {}) as Partial<LlmConfig>;

    // If apiKey is masked or blank on update, keep the stored one.
    let apiKey = incoming.apiKey?.trim() || "";
    if (existing && (apiKey.includes("••••") || !apiKey)) {
      apiKey = existing.config.apiKey || "";
    }

    const config: LlmConfig = {
      baseUrl: String(incoming.baseUrl || "").trim(),
      apiKey,
      model: String(incoming.model || "").trim(),
      temperature: Number.isFinite(Number(incoming.temperature)) ? Number(incoming.temperature) : 0.3,
      maxTokens: Number.isFinite(Number(incoming.maxTokens)) ? Number(incoming.maxTokens) : 1024,
      headers: (incoming.headers && typeof incoming.headers === "object" ? incoming.headers : {}) as Record<string, string>,
    };

    if (!config.baseUrl) return NextResponse.json({ ok: false, error: "Base URL is required" }, { status: 400 });
    if (!config.model) return NextResponse.json({ ok: false, error: "Model is required" }, { status: 400 });

    const acc = await upsertLlmAccount({
      id: body.id ? String(body.id) : undefined,
      name,
      config,
      enabled: body.enabled !== false,
    });

    await auditLog({
      actor: guard.role,
      role: guard.role,
      action: "llm.save",
      resource: "/api/llm",
      detail: `Saved LLM integration "${name}" (${config.baseUrl})`,
      ip: request.headers.get("x-forwarded-for") || "",
    });

    // Auto-test on save so status is meaningful immediately.
    const test = await testLlmConnection(acc);
    await updateLlmStatus(acc.id, test.ok ? "connected" : "error");

    return NextResponse.json({
      ok: true,
      account: { ...acc, config: { ...acc.config, apiKey: undefined } },
      test: { ok: test.ok, answer: test.answer?.slice(0, 200), error: test.error, model: test.model },
    });
  } catch (err) {
    console.error("[api/llm] save failed:", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 400 });
  }
}

export async function DELETE(request: NextRequest) {
  const guard = await requireRole(request, "llm.update");
  if (guard.denied) return guard.denied;
  const id = request.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ ok: false, error: "id required" }, { status: 400 });
  await deleteLlmAccount(id);
  await auditLog({
    actor: guard.role,
    role: guard.role,
    action: "llm.delete",
    resource: "/api/llm",
    detail: `Deleted LLM integration ${id}`,
    ip: request.headers.get("x-forwarded-for") || "",
  });
  return NextResponse.json({ ok: true });
}
