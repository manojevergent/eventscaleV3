import { NextResponse } from "next/server";
import { listContracts } from "@/lib/billing";

export async function GET() {
  try {
    const data = await listContracts();
    return NextResponse.json(data);
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
