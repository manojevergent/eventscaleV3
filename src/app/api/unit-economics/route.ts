import { NextResponse } from "next/server";
import { getUnitEconomics } from "@/lib/unit-economics";

export async function GET() {
  return NextResponse.json(await getUnitEconomics());
}
