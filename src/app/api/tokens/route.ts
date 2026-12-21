import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { createStoredApiToken, listApiTokens, revokeApiToken } from "@/lib/api-tokens";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "tokens.view");
  if (guard.denied) return guard.denied;
  const tokens = await listApiTokens();
  return NextResponse.json({ ok: true, tokens });
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "tokens.create");
  if (guard.denied) return guard.denied;
  const body = await request.json().catch(() => ({}));
  const name = String(body.name || "api").trim();
  const role = String(body.role || guard.role);
  const out = await createStoredApiToken({ name, role, createdBy: guard.name || guard.role, expDays: Number(body.expDays || 90) });
  return NextResponse.json({ ok: true, ...out });
}

export async function DELETE(request: NextRequest) {
  const guard = await requireRole(request, "tokens.revoke");
  if (guard.denied) return guard.denied;
  const id = request.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ ok: false, error: "id required" }, { status: 400 });
  await revokeApiToken(id);
  return NextResponse.json({ ok: true });
}
