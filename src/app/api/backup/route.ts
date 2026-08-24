import { NextRequest, NextResponse } from "next/server";
import { requireRole, auditLog } from "@/lib/guard";
import { createBackup, listBackups, restoreBackup } from "@/lib/backup";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "backup.view");
  if (guard.denied) return guard.denied;
  return NextResponse.json({ ok: true, backups: await listBackups() });
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "backup.create");
  if (guard.denied) return guard.denied;
  const body = await request.json().catch(() => ({}));
  try {
    if (body.restoreId) {
      const out = await restoreBackup(String(body.restoreId));
      await auditLog({ actor: guard.name || guard.role, role: guard.role, action: "backup.restore", resource: "/api/backup", detail: String(body.restoreId) });
      return NextResponse.json({ ok: true, ...out });
    }
    const snap = await createBackup(guard.name || guard.role);
    await auditLog({ actor: guard.name || guard.role, role: guard.role, action: "backup.create", resource: "/api/backup", detail: snap.id });
    return NextResponse.json({ ok: true, ...snap });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
