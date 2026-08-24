import { NextRequest, NextResponse } from "next/server";
import { listBudgets, upsertBudget, deleteBudget } from "@/lib/budgets";
import { requireRole, auditLog } from "@/lib/guard";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "budgets.view");
  if (guard.denied) return guard.denied;
  const budgets = await listBudgets();
  const totalBudget = budgets.reduce((a, b) => a + b.amount, 0);
  const totalSpend = budgets.reduce((a, b) => a + b.mtdSpend, 0);
  const totalForecast = budgets.reduce((a, b) => a + b.forecast, 0);
  const atRisk = budgets.filter((b) => b.status !== "on-track").length;
  return NextResponse.json({ budgets, summary: { totalBudget, totalSpend, totalForecast, atRisk } });
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "budgets.create");
  if (guard.denied) return guard.denied;
  const body = await request.json().catch(() => ({}));
  const { id, name, scope, team, amount } = body;
  if (!name || !amount) {
    return NextResponse.json({ ok: false, error: "name and amount are required" }, { status: 400 });
  }
  try {
    const budget = await upsertBudget({ id, name, scope: scope || "team", team: team || "Company", amount: Number(amount) });
    await auditLog({
      actor: guard.role,
      role: guard.role,
      action: "budgets.create",
      resource: "/api/budgets",
      detail: "Upserted budget " + name + " (" + amount + ")",
      ip: request.headers.get("x-forwarded-for") || "",
    });
    return NextResponse.json({ ok: true, budget });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const { id } = await request.json().catch(() => ({}));
  if (!id) return NextResponse.json({ ok: false, error: "id required" }, { status: 400 });
  try {
    await deleteBudget(id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
