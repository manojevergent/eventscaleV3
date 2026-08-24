import { NextRequest, NextResponse } from "next/server";
import { requireRole, auditLog } from "@/lib/guard";
import { publicAppConfig, readAppConfig, upsertAppConfig } from "@/lib/app-config";

const DEFAULT_CONFIG: Record<string, string> = {
  retention_days: "90",
  retention_years: "2",
  backup_enabled: "true",
  backup_interval_hours: "24",
  newrelic_accounts: "[]",
};

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "settings.view");
  if (guard.denied) return guard.denied;
  let config = { ...DEFAULT_CONFIG };
  try {
    config = { ...config, ...(await readAppConfig()) };
  } catch (err) {
    console.error("[settings] ClickHouse unavailable, returning defaults:", err);
  }
  return NextResponse.json({ config: publicAppConfig(config) });
}

export async function PUT(request: NextRequest) {
  const guard = await requireRole(request, "settings.update");
  if (guard.denied) return guard.denied;
  const body = await request.json().catch(() => ({}));
  const patch: Record<string, string> = body.config || body;
  try {
    const previous = await readAppConfig().catch(() => ({} as Record<string, string>));
    await upsertAppConfig(patch, previous);
    await auditLog({
      actor: guard.role,
      role: guard.role,
      action: "settings.update",
      resource: "/api/settings",
      detail: "Updated keys: " + Object.keys(patch).join(", "),
      ip: request.headers.get("x-forwarded-for") || "",
    });
    const config = publicAppConfig(await readAppConfig());
    return NextResponse.json({ ok: true, config });
  } catch (err) {
    console.error("[settings] save failed:", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
