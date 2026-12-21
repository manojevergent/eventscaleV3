import { NextRequest, NextResponse } from "next/server";
import { requireRole, auditLog } from "@/lib/guard";
import {
  deleteEventRule,
  getEventApproval,
  getCalendarSyncStatus,
  getEventInsights,
  getEventSuggestions,
  listEventRules,
  setEventApproval,
  upsertEventRule,
  type EventApproval,
  type PlannedEventRule,
} from "@/lib/planned-intelligence";
import { assignEventCustomers, listPlannedEvents } from "@/lib/calendar";
import { listCustomerRecords } from "@/lib/customer-assets";
import { createReportSchedule } from "@/lib/reports";

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { out.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

async function handleImportAssignments(raw: string, actor: string) {
  const lines = String(raw || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { assigned: 0, skipped: 0, detail: "empty file" };
  const header = parseCsvLine(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z0-9]+/g, "_"));
  const hasHeader = header.some((h) => /event|id|customer|summary/.test(h));
  const idCol = hasHeader ? Math.max(0, header.findIndex((h) => h === "event_id" || h === "eventid" || h === "id")) : 0;
  const customerCol = hasHeader
    ? header.findIndex((h) => h === "customer" || h === "customer_name" || h === "customername" || h === "assign_to_customer")
    : 1;
  const summaryCol = hasHeader ? header.findIndex((h) => h === "summary" || h === "event" || h === "title") : -1;
  const dataLines = hasHeader ? lines.slice(1) : lines;

  const customers = await listCustomerRecords();
  const byLowerName = new Map(customers.map((c) => [c.name.toLowerCase(), c]));
  const byId = new Map(customers.map((c) => [c.id, c]));
  const events = await listPlannedEvents({ fromIso: "2020-01-01T00:00:00.000Z", limit: 20000 });
  const groups = new Map<string, { customerId: string; customerName: string; ids: string[] }>();
  let skipped = 0;
  let assigned = 0;
  for (const line of dataLines) {
    const cols = parseCsvLine(line);
    const rawCustomer = customerCol >= 0 ? cols[customerCol] || "" : "";
    const rawId = cols[idCol] || "";
    const rawSummary = summaryCol >= 0 ? cols[summaryCol] || "" : "";
    const lower = rawCustomer.toLowerCase();
    const isIgnore = lower === "ignore" || lower === "__ignore__" || lower === "ignored";
    const customer = isIgnore ? null : byId.get(rawCustomer) || byLowerName.get(lower);
    if (!isIgnore && !customer) { skipped++; continue; }
    let matchedIds: string[] = [];
    if (rawId) {
      const exact = events.find((e) => e.id === rawId);
      if (exact) matchedIds = [exact.id];
      else if (rawId.includes("*")) {
        const needle = rawId.replace(/\*/g, "").toLowerCase();
        matchedIds = events.filter((e) => e.summary.toLowerCase().includes(needle)).map((e) => e.id);
      }
    } else if (rawSummary) {
      const needle = rawSummary.toLowerCase();
      matchedIds = events.filter((e) => e.summary.toLowerCase().includes(needle)).map((e) => e.id);
    }
    if (!matchedIds.length) { skipped++; continue; }
    const customerId = isIgnore ? "__IGNORE__" : customer!.id;
    const customerName = isIgnore ? "__IGNORE__" : customer!.name;
    const key = customerId + "|" + customerName;
    const g = groups.get(key) || { customerId, customerName, ids: [] };
    g.ids.push(...matchedIds);
    groups.set(key, g);
    assigned += matchedIds.length;
  }
  for (const g of groups.values()) {
    const unique = Array.from(new Set(g.ids));
    for (let i = 0; i < unique.length; i += 500) {
      await assignEventCustomers(unique.slice(i, i + 500), g.customerId, g.customerName, "manual");
    }
  }
  return { assigned, skipped, groups: groups.size, detail: `Imported ${assigned} assignment(s)` };
}

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "calendar.insights.view");
  if (guard.denied) return guard.denied;
  try {
    const sp = request.nextUrl.searchParams;
    const op = sp.get("op") || "";
    if (op === "status") {
      return NextResponse.json({ ok: true, status: await getCalendarSyncStatus() });
    }
    if (op === "rules") {
      return NextResponse.json({ ok: true, rules: await listEventRules() });
    }
    if (op === "approval") {
      const eventId = sp.get("eventId") || "";
      if (!eventId) return NextResponse.json({ ok: false, error: "eventId is required" }, { status: 400 });
      return NextResponse.json({ ok: true, approval: await getEventApproval(eventId) });
    }
    if (op === "event" || op === "debrief") {
      const eventId = sp.get("eventId") || "";
      if (!eventId) return NextResponse.json({ ok: false, error: "eventId is required" }, { status: 400 });
      const preRaw = sp.get("preBuffer");
      const postRaw = sp.get("postBuffer");
      const pre = preRaw != null && preRaw !== "" ? Number(preRaw) : undefined;
      const post = postRaw != null && postRaw !== "" ? Number(postRaw) : undefined;
      const insights = await getEventInsights(eventId, pre, post);
      if (!insights) return NextResponse.json({ ok: false, error: "Event not found" }, { status: 404 });
      return NextResponse.json({ ok: true, insights: op === "debrief" ? { debrief: insights.debrief, approval: insights.approval, analysis: insights.analysis } : insights });
    }
    const eventId = sp.get("eventId");
    if (op === "suggest" || eventId) {
      const events = eventId ? await listPlannedEvents({ ids: [eventId], limit: 1 }) : [];
      const suggestions = await getEventSuggestions(events);
      return NextResponse.json({ ok: true, suggestions });
    }
    return NextResponse.json({ ok: false, error: "unknown op" }, { status: 400 });
  } catch (err) {
    console.error("[api/calendar/insights] GET failed:", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "calendar.insights.update");
  if (guard.denied) return guard.denied;
  try {
    const body = await request.json();
    const op = String(body.op || "");

    if (op === "suggestions") {
      const ids = Array.isArray(body.eventIds) ? body.eventIds.filter((x: unknown): x is string => typeof x === "string") : [];
      const events = ids.length
        ? await listPlannedEvents({ ids: ids.slice(0, 5000), limit: 5000 })
        : (await listPlannedEvents({ limit: 5000 })).filter((e) => !e.customerId && e.customer !== "__IGNORE__").slice(0, 1000);
      const suggestions = await getEventSuggestions(events);
      return NextResponse.json({ ok: true, suggestions });
    }

    if (op === "apply-suggestions") {
      const items = Array.isArray(body.items) ? body.items as Array<{ eventId?: string; customerId?: string; customerName?: string }> : [];
      const customers = await listCustomerRecords();
      const valid = items.filter((i) => i.eventId && i.customerId && customers.some((c) => c.id === i.customerId));
      const grouped = new Map<string, { eventIds: string[]; name: string }>();
      for (const item of valid) {
        const c = customers.find((x) => x.id === item.customerId)!;
        const g = grouped.get(c.id) || { eventIds: [], name: c.name };
        g.eventIds.push(String(item.eventId));
        grouped.set(c.id, g);
      }
      let applied = 0;
      for (const [customerId, g] of grouped) {
        await assignEventCustomers(g.eventIds, customerId, g.name, "auto");
        applied += g.eventIds.length;
      }
      await auditLog({
        actor: guard.name || guard.role,
        role: guard.role,
        action: "calendar.events.apply_suggestions",
        resource: "/api/calendar/insights",
        detail: `${applied} events applied`,
        ip: request.headers.get("x-forwarded-for") || "",
      });
      return NextResponse.json({ ok: true, applied });
    }

    if (op === "rule-save") {
      const input = body as Partial<PlannedEventRule>;
      if (!input.pattern || !input.customerId || !input.customerName) {
        return NextResponse.json({ ok: false, error: "pattern, customerId and customerName are required" }, { status: 400 });
      }
      const rule = await upsertEventRule({
        id: input.id,
        pattern: input.pattern,
        matchType: input.matchType || "contains",
        customerId: input.customerId,
        customerName: input.customerName,
        priority: input.priority,
        createdBy: guard.name || guard.role,
      });
      await auditLog({
        actor: guard.name || guard.role,
        role: guard.role,
        action: "calendar.rule.save",
        resource: "/api/calendar/insights",
        detail: `${rule.pattern} → ${rule.customerName}`,
        ip: request.headers.get("x-forwarded-for") || "",
      });
      return NextResponse.json({ ok: true, rule });
    }

    if (op === "rule-delete") {
      const id = String(body.id || "");
      if (!id) return NextResponse.json({ ok: false, error: "id required" }, { status: 400 });
      await deleteEventRule(id);
      await auditLog({
        actor: guard.name || guard.role,
        role: guard.role,
        action: "calendar.rule.delete",
        resource: "/api/calendar/insights",
        detail: id,
        ip: request.headers.get("x-forwarded-for") || "",
      });
      return NextResponse.json({ ok: true });
    }

    if (op === "approval") {
      const eventId = String(body.eventId || "");
      const status = String(body.status || "pending") as EventApproval["status"];
      if (!eventId || !["draft", "pending", "approved", "rejected"].includes(status)) {
        return NextResponse.json({ ok: false, error: "eventId and valid status required" }, { status: 400 });
      }
      const approval = await setEventApproval({
        eventId,
        status,
        estimatedCost: body.estimatedCost != null ? Number(body.estimatedCost) || 0 : undefined,
        approvedCost: body.approvedCost != null ? Number(body.approvedCost) || 0 : undefined,
        requestedBy: guard.name || guard.role,
        approvedBy: status === "approved" || status === "rejected" ? (guard.name || guard.role) : undefined,
        note: body.note != null ? String(body.note) : undefined,
      });
      await auditLog({
        actor: guard.name || guard.role,
        role: guard.role,
        action: "calendar.event.approval",
        resource: "/api/calendar/insights",
        detail: `event=${eventId} status=${status}`,
        ip: request.headers.get("x-forwarded-for") || "",
      });
      return NextResponse.json({ ok: true, approval });
    }

    if (op === "import-assignments") {
      const result = await handleImportAssignments(String(body.raw || ""), guard.name || guard.role);
      await auditLog({
        actor: guard.name || guard.role,
        role: guard.role,
        action: "calendar.events.import_assignments",
        resource: "/api/calendar/insights",
        detail: result.detail,
        ip: request.headers.get("x-forwarded-for") || "",
      });
      return NextResponse.json({ ok: true, ...result });
    }

    if (op === "schedule-export") {
      const schedule = await createReportSchedule({
        name: String(body.name || "Planned events export"),
        cadence: String(body.cadence || "weekly"),
        format: String(body.format || "CSV"),
        audience: String(body.audience || "Planned events"),
        recipients: Array.isArray(body.recipients) ? body.recipients.map(String) : [],
        section: "planned-events",
        period: String(body.period || "30d"),
        enabled: body.enabled !== false,
      });
      await auditLog({
        actor: guard.name || guard.role,
        role: guard.role,
        action: "calendar.events.schedule_export",
        resource: "/api/calendar/insights",
        detail: `${schedule.name} (${schedule.cadence}/${schedule.format})`,
        ip: request.headers.get("x-forwarded-for") || "",
      });
      return NextResponse.json({ ok: true, schedule });
    }

    return NextResponse.json({ ok: false, error: "unknown op" }, { status: 400 });
  } catch (err) {
    console.error("[api/calendar/insights] POST failed:", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
