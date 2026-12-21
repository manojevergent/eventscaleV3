import { NextRequest, NextResponse } from "next/server";
import { getBillingConfig, setBillingConfig } from "@/lib/billing";

export async function GET() {
  const config = await getBillingConfig();
  return NextResponse.json({ config });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const patch = body.config || body;
  if (typeof patch !== "object" || Array.isArray(patch) || Object.keys(patch).length === 0) {
    return NextResponse.json({ ok: false, error: "no config keys provided" }, { status: 400 });
  }
  try {
    const config = await setBillingConfig(patch);
    return NextResponse.json({ ok: true, config });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
