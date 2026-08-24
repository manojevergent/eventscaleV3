import { NextRequest, NextResponse } from "next/server";
import { listEvents } from "@/lib/events";
import { requireRole } from "@/lib/guard";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "events.view");
  if (guard.denied) return guard.denied;
  return NextResponse.json({ events: await listEvents() });
}
