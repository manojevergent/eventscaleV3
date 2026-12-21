import { NextRequest, NextResponse } from "next/server";
import { requireRole, auditLog } from "@/lib/guard";
import {
  listPlannerTemplates,
  getPlannerTemplate,
  savePlannerTemplate,
  deletePlannerTemplate,
  PlannerTemplate,
} from "@/lib/planner-templates";

export async function GET(request: NextRequest) {
  const role = await requireRole(request, "capacity-planner.templates");
  if ("denied" in role) return role.denied;

  const sp = request.nextUrl.searchParams;
  const customer = sp.get("customer") || undefined;
  const region = sp.get("region") || undefined;
  const engine = sp.get("engine") || undefined;

  const templates = await listPlannerTemplates({ customer, region, engine });
  return NextResponse.json({ templates });
}

export async function POST(request: NextRequest) {
  const role = await requireRole(request, "capacity-planner.templates");
  if ("denied" in role) return role.denied;

  const body = (await request.json().catch(() => ({}))) as Partial<PlannerTemplate>;
  if (!body.name) {
    return NextResponse.json({ error: "name is required" }, { status: 400 });
  }
  if (!body.config) {
    return NextResponse.json({ error: "config is required" }, { status: 400 });
  }

  const template = await savePlannerTemplate(body as Partial<PlannerTemplate> & { name: string });
  await auditLog({
    actor: role.role || "unknown",
    role: role.role || "unknown",
    action: "capacity-planner.templates.save",
    resource: "/api/capacity-planner/templates",
    detail: `Saved planner template '${template.name}' (${template.customer || "no customer"} / ${template.region || "any region"})`,
  });
  return NextResponse.json({ ok: true, template });
}

export async function DELETE(request: NextRequest) {
  const role = await requireRole(request, "capacity-planner.templates");
  if ("denied" in role) return role.denied;

  const id = request.nextUrl.searchParams.get("id");
  if (!id) {
    return NextResponse.json({ error: "id is required" }, { status: 400 });
  }
  const existing = await getPlannerTemplate(id);
  if (!existing) {
    return NextResponse.json({ error: "template not found" }, { status: 404 });
  }

  const ok = await deletePlannerTemplate(id);
  await auditLog({
    actor: role.role || "unknown",
    role: role.role || "unknown",
    action: "capacity-planner.templates.delete",
    resource: "/api/capacity-planner/templates",
    detail: `Deleted planner template '${existing.name}'`,
  });
  return NextResponse.json({ ok });
}
