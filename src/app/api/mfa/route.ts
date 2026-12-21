import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { beginMfa, confirmMfa, disableMfa, mfaStatus } from "@/lib/mfa";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "mfa.view");
  if (guard.denied) return guard.denied;
  if (!guard.id) return NextResponse.json({ ok: false, error: "No user id on session" }, { status: 400 });
  return NextResponse.json({ ok: true, ...(await mfaStatus(guard.id)) });
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "mfa.update");
  if (guard.denied) return guard.denied;
  if (!guard.id) return NextResponse.json({ ok: false, error: "No user id on session" }, { status: 400 });
  const body = await request.json().catch(() => ({}));
  const action = String(body.action || "begin");
  try {
    if (action === "begin") {
      const out = await beginMfa(guard.id, guard.name || "user");
      return NextResponse.json({ ok: true, ...out });
    }
    if (action === "confirm") {
      await confirmMfa(guard.id, String(body.code || ""));
      return NextResponse.json({ ok: true, enabled: true });
    }
    if (action === "disable") {
      await disableMfa(guard.id);
      return NextResponse.json({ ok: true, enabled: false });
    }
    return NextResponse.json({ ok: false, error: "Unknown action" }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err) }, { status: 400 });
  }
}
