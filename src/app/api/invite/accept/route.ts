import { NextRequest, NextResponse } from "next/server";
import { acceptInvite } from "@/lib/identity";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const user = await acceptInvite({
      token: String(body.token || ""),
      name: String(body.name || "").trim(),
      password: String(body.password || ""),
    });
    return NextResponse.json({ ok: true, name: user.name });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err) }, { status: 400 });
  }
}
