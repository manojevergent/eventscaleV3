import { NextRequest, NextResponse } from "next/server";
import { completePasswordReset, requestPasswordReset } from "@/lib/identity";

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const origin = request.nextUrl.origin;
  if (body.token && body.password) {
    try {
      await completePasswordReset(String(body.token), String(body.password));
      return NextResponse.json({ ok: true });
    } catch (err) {
      return NextResponse.json({ ok: false, error: String(err) }, { status: 400 });
    }
  }
  const name = String(body.name || "").trim();
  if (!name) return NextResponse.json({ ok: false, error: "name required" }, { status: 400 });
  await requestPasswordReset(name, origin);
  return NextResponse.json({ ok: true });
}
