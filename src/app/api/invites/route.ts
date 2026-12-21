import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { createInvite } from "@/lib/identity";

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "invites.create");
  if (guard.denied) return guard.denied;
  const body = await request.json().catch(() => ({}));
  const email = String(body.email || "").trim();
  const role = String(body.role || "viewer");
  if (!email.includes("@")) return NextResponse.json({ ok: false, error: "Valid email required" }, { status: 400 });
  const origin = request.nextUrl.origin;
  const out = await createInvite({ email, role, invitedBy: guard.name || guard.role, origin });
  return NextResponse.json({ ok: true, url: out.url });
}
