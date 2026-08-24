import { NextRequest, NextResponse } from "next/server";
import { requireRole, auditLog } from "@/lib/guard";
import {
  listReportSchedules,
  createReportSchedule,
  updateReportSchedule,
  deleteReportSchedule,
  runReportSchedule,
  listEmailOutbox,
  CADENCE_OPTIONS,
  SECTION_OPTIONS,
} from "@/lib/reports";

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "reports.list");
  if (guard.denied) return guard.denied;
  const [schedules, outbox] = await Promise.all([listReportSchedules(), listEmailOutbox()]);
  await auditLog({
    actor: guard.role,
    role: guard.role,
    action: "reports.list",
    resource: "/api/reports",
    detail: schedules.length + " schedules",
    ip: request.headers.get("x-forwarded-for") || "",
  });
  return NextResponse.json({ schedules, outbox, cadenceOptions: CADENCE_OPTIONS, sectionOptions: SECTION_OPTIONS });
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "reports.create");
  if (guard.denied) return guard.denied;
  const body = await request.json().catch(() => ({}));
  try {
    const schedule = await createReportSchedule({
      name: body.name,
      cadence: body.cadence,
      format: body.format,
      audience: body.audience,
      recipients: body.recipients,
      section: body.section,
      period: body.period,
      enabled: body.enabled,
    });
    await auditLog({
      actor: guard.role,
      role: guard.role,
      action: "reports.create",
      resource: "/api/reports",
      detail: schedule.name + " (" + schedule.cadence + ")",
      ip: request.headers.get("x-forwarded-for") || "",
    });
    return NextResponse.json({ ok: true, schedule });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err) }, { status: 400 });
  }
}

export async function PATCH(request: NextRequest) {
  const guard = await requireRole(request, "reports.update");
  if (guard.denied) return guard.denied;
  const body = await request.json().catch(() => ({}));
  if (!body.id) return NextResponse.json({ ok: false, error: "missing id" }, { status: 400 });
  try {
    const ok = await updateReportSchedule(String(body.id), {
      name: body.name,
      cadence: body.cadence,
      format: body.format,
      audience: body.audience,
      recipients: body.recipients,
      section: body.section,
      period: body.period,
      enabled: body.enabled,
    });
    await auditLog({
      actor: guard.role,
      role: guard.role,
      action: "reports.update",
      resource: "/api/reports/" + body.id,
      detail: "id=" + body.id,
      ip: request.headers.get("x-forwarded-for") || "",
    });
    return NextResponse.json({ ok });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err) }, { status: 400 });
  }
}

export async function DELETE(request: NextRequest) {
  const guard = await requireRole(request, "reports.delete");
  if (guard.denied) return guard.denied;
  const body = await request.json().catch(() => ({}));
  if (!body.id) return NextResponse.json({ ok: false, error: "missing id" }, { status: 400 });
  try {
    await deleteReportSchedule(String(body.id));
    await auditLog({
      actor: guard.role,
      role: guard.role,
      action: "reports.delete",
      resource: "/api/reports/" + body.id,
      detail: "id=" + body.id,
      ip: request.headers.get("x-forwarded-for") || "",
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err) }, { status: 400 });
  }
}

export async function PUT(request: NextRequest) {
  const guard = await requireRole(request, "reports.run");
  if (guard.denied) return guard.denied;
  const body = await request.json().catch(() => ({}));
  if (!body.id) return NextResponse.json({ ok: false, error: "missing id" }, { status: 400 });
  const result = await runReportSchedule(String(body.id));
  await auditLog({
    actor: guard.role,
    role: guard.role,
    action: "reports.run",
    resource: "/api/reports/" + body.id,
    detail: result.status + (result.detail ? " - " + result.detail : ""),
    ip: request.headers.get("x-forwarded-for") || "",
  });
  return NextResponse.json({ ok: result.ok, status: result.status, detail: result.detail });
}
