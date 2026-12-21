import { NextRequest, NextResponse } from "next/server";
import { requireRole, auditLog } from "@/lib/guard";
import { listUsers, createUser, deleteUser } from "@/lib/users";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "users.view");
  if (guard.denied) return guard.denied;
  try {
    const users = await listUsers();
    const safeUsers = users.map(({ passwordHash: _, ...u }) => u);
    return NextResponse.json({ ok: true, users: safeUsers });
  } catch (err) {
    console.error("[api/users] list failed:", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "users.create");
  if (guard.denied) return guard.denied;
  try {
    const body = await request.json();
    const name = String(body.name || "").trim();
    const password = String(body.password || "");
    const role = String(body.role || "viewer");
    const label = String(body.label || name);

    if (!name || !password) {
      return NextResponse.json({ ok: false, error: "Username and password are required" }, { status: 400 });
    }

    const user = await createUser({ name, password, role, label });
    await auditLog({
      actor: guard.name || guard.role,
      role: guard.role,
      action: "users.create",
      resource: "/api/users",
      detail: `Created user ${name} with role ${role}`,
    });

    const { passwordHash: _, ...safeUser } = user;
    return NextResponse.json({ ok: true, user: safeUser });
  } catch (err) {
    console.error("[api/users] create failed:", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const guard = await requireRole(request, "users.delete");
  if (guard.denied) return guard.denied;
  try {
    const id = request.nextUrl.searchParams.get("id");
    if (!id) return NextResponse.json({ ok: false, error: "User id required" }, { status: 400 });

    await deleteUser(id);
    await auditLog({
      actor: guard.name || guard.role,
      role: guard.role,
      action: "users.delete",
      resource: "/api/users",
      detail: `Deleted user id ${id}`,
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[api/users] delete failed:", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
