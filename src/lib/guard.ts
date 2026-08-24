// Node-only RBAC guard + audit trail writer. Import this from route handlers,
// never from the Edge middleware (it pulls in @clickhouse/client).

import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { chInsertRows, chSelect } from "@/lib/clickhouse";
import { canAccess, roleForPath, type Role } from "@/lib/rbac";

interface SessionUser {
  role?: string;
  name?: string;
  email?: string;
  image?: string;
  id?: string;
}

async function identityFromRequest(req: NextRequest): Promise<{ role: string; name: string; id: string }> {
  const header = req.headers.get("authorization") || "";
  if (header.toLowerCase().startsWith("bearer ")) {
    const token = header.slice(7).trim();
    if (token.startsWith("es1.")) {
      const { verifyStoredApiToken } = await import("@/lib/api-tokens");
      const parsed = await verifyStoredApiToken(token);
      if (parsed) return { role: parsed.role, name: parsed.sub, id: parsed.jti };
    }
  }
  const session = await auth();
  const user = session?.user as SessionUser | undefined;
  return { role: (user?.role as Role) || "", name: user?.name || user?.email || "", id: user?.id || "" };
}

// API guard: returns the user's role if allowed, else writes an audit entry and
// returns a 403 NextResponse. Use at the top of restricted route handlers.
export async function requireRole(req: NextRequest, action: string): Promise<{ role: string; name: string; id: string; denied?: never } | { role?: never; name?: never; id?: never; denied: NextResponse }> {
  const ident = await identityFromRequest(req);
  const role = ident.role;
  const pathname = req.nextUrl.pathname;
  if (canAccess(role, pathname)) return { role, name: ident.name, id: ident.id };

  const denied = NextResponse.json({ error: "Forbidden — insufficient role for " + pathname }, { status: 403 });
  await auditLog({
    actor: ident.name || "anonymous",
    role: role || "none",
    action,
    resource: pathname,
    status: "denied",
    detail: `Blocked by RBAC (required: ${(roleForPath(pathname) || []).join(", ")})`,
    ip: req.headers.get("x-forwarded-for") || req.headers.get("x-real-ip") || "",
  });
  return { denied };
}

export async function auditLog(entry: {
  actor: string;
  role: string;
  action: string;
  resource?: string;
  detail?: string;
  ip?: string;
  status?: string;
}): Promise<void> {
  try {
    const now = new Date().toISOString().slice(0, 19).replace("T", " ");
    await chInsertRows("eventscale.audit_log", [
      {
        timestamp: now,
        actor: entry.actor,
        role: entry.role,
        action: entry.action,
        resource: entry.resource || "",
        detail: entry.detail || "",
        ip: entry.ip || "",
        status: entry.status || "ok",
      },
    ]);
  } catch (err) {
    console.error("[audit] write failed:", err);
  }
}

export interface AuditEntry {
  timestamp: string;
  actor: string;
  role: string;
  action: string;
  resource: string;
  detail: string;
  ip: string;
  status: string;
}

export async function listAuditLog(limit = 100): Promise<AuditEntry[]> {
  try {
    const cap = Math.min(500, Math.max(1, limit));
    return await chSelect<AuditEntry>(
      `SELECT timestamp, actor, role, action, resource, detail, ip, status
        FROM eventscale.audit_log ORDER BY timestamp DESC LIMIT {limit:UInt32}`,
      { limit: cap }
    );
  } catch (err) {
    console.error("[audit] list failed:", err);
    return [];
  }
}
