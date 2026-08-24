import { NextResponse } from "next/server";
import { listRecommendations } from "@/lib/recommendations";

export async function GET() {
  const data = await listRecommendations();
  return NextResponse.json(data);
}
