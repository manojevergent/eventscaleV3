import { clickhouse } from "@/lib/clickhouse";
import { eventCostsAsync } from "@/lib/events";
import { listCustomerStats } from "@/lib/customers";
import { sendEmail, readSmtpConfigFromStore, type EmailAttachment } from "@/lib/email";
import { generatePdfReport } from "@/lib/pdf-report";

export interface ReportSchedule {
  id: string;
  name: string;
  cadence: string;
  format: string;
  audience: string;
  recipients: string[];
  section: string;
  period: string;
  enabled: boolean;
  lastRunAt: string | null;
  lastStatus: string;
  createdAt: string;
  updatedAt: string;
}

export interface OutboxItem {
  id: string;
  scheduleId: string;
  toAddress: string;
  subject: string;
  status: string;
  transport: string;
  error: string;
  createdAt: string;
  sentAt: string | null;
}

export const CADENCE_OPTIONS = [
  { label: "Daily", value: "daily" },
  { label: "Weekly", value: "weekly" },
  { label: "Monthly", value: "monthly" },
];

export const SECTION_OPTIONS = [
  { label: "Cost overview", value: "overview" },
  { label: "Events", value: "events" },
  { label: "Planned events", value: "planned-events" },
  { label: "Capacity", value: "capacity" },
  { label: "Customers", value: "customers" },
];

function esc(s: string) {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\u0000/g, "");
}

function cuid(): string {
  return "sched_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

async function queryRows(sql: string): Promise<Array<Record<string, string>>> {
  const result = await clickhouse.query({ query: sql, format: "JSONEachRow" });
  return (await result.json()) as Array<Record<string, string>>;
}

function parseRecipients(v: string): string[] {
  try {
    const parsed = JSON.parse(v || "[]");
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return String(v || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
}

export async function listReportSchedules(): Promise<ReportSchedule[]> {
  try {
    const rows = await queryRows("SELECT * FROM eventscale.report_schedules FINAL ORDER BY created_at");
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      cadence: r.cadence,
      format: r.format,
      audience: r.audience || "",
      recipients: parseRecipients(r.recipients),
      section: r.section || "overview",
      period: r.period || "7d",
      enabled: Number(r.enabled) === 1,
      lastRunAt: r.last_run_at || null,
      lastStatus: r.last_status || "",
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  } catch (err) {
    console.error("[reports] list failed:", err);
    return [];
  }
}

export async function createReportSchedule(input: Partial<ReportSchedule>): Promise<ReportSchedule> {
  const id = cuid();
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  const recipients = JSON.stringify(Array.isArray(input.recipients) ? input.recipients : []);
  const name = esc(input.name || "Untitled report");
  await clickhouse.command({
    query: `
      INSERT INTO eventscale.report_schedules (id, name, cadence, format, audience, recipients, section, period, enabled, created_at, updated_at)
      VALUES ('${id}', '${name}', '${esc(input.cadence || "weekly")}', '${esc(input.format || "PDF")}',
              '${esc(input.audience || "")}', '${recipients}', '${esc(input.section || "overview")}',
              '${esc(input.period || "7d")}', ${input.enabled === false ? 0 : 1}, '${now}', '${now}')`,
  });
  return {
    id,
    name: input.name || "Untitled report",
    cadence: input.cadence || "weekly",
    format: input.format || "PDF",
    audience: input.audience || "",
    recipients: Array.isArray(input.recipients) ? input.recipients : [],
    section: input.section || "overview",
    period: input.period || "7d",
    enabled: input.enabled !== false,
    lastRunAt: null,
    lastStatus: "",
    createdAt: now,
    updatedAt: now,
  };
}

export async function updateReportSchedule(id: string, patch: Partial<ReportSchedule>): Promise<boolean> {
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  const existing = (await listReportSchedules()).find((s) => s.id === id);
  if (!existing) return false;
  const merged: ReportSchedule = {
    ...existing,
    ...patch,
    updatedAt: now,
  };
  await clickhouse.command({
    query: `
      INSERT INTO eventscale.report_schedules (id, name, cadence, format, audience, recipients, section, period, enabled, last_run_at, last_status, created_at, updated_at)
      VALUES ('${esc(merged.id)}', '${esc(merged.name)}', '${esc(merged.cadence)}', '${esc(merged.format)}',
              '${esc(merged.audience)}', '${JSON.stringify(merged.recipients)}', '${esc(merged.section)}',
              '${esc(merged.period)}', ${merged.enabled ? 1 : 0}, ${merged.lastRunAt ? "'" + merged.lastRunAt + "'" : "NULL"},
              '${esc(merged.lastStatus)}', '${esc(merged.createdAt)}', '${now}')`,
  });
  return true;
}

export async function deleteReportSchedule(id: string): Promise<void> {
  await clickhouse.command({
    query: `ALTER TABLE eventscale.report_schedules DELETE WHERE id = '${id}'`,
  });
}

async function buildText(section: string, period: string): Promise<string> {
  const days = period === "30d" ? 30 : period === "1d" ? 1 : 7;
  const now = new Date().toISOString();
  const parts: string[] = [];
  parts.push("EventScale report | " + section + " | " + period);
  parts.push("Generated: " + now);
  parts.push("");

  try {
    const rows = await queryRows(`
      SELECT toString(sum(cost_usd)) AS v FROM eventscale.resource_cost
      WHERE timestamp >= now() - INTERVAL ${days} DAY`);
    const total = Number(rows[0]?.v || 0);
    parts.push("Total spend (" + days + "d): $" + total.toLocaleString("en-US", { maximumFractionDigits: 2 }));
    parts.push("Daily average: $" + (total / Math.max(1, days)).toLocaleString("en-US", { maximumFractionDigits: 2 }));

    const top = await queryRows(`
      SELECT service, toString(sum(cost_usd)) AS cost FROM eventscale.resource_cost
      WHERE timestamp >= now() - INTERVAL ${days} DAY
      GROUP BY service ORDER BY cost DESC LIMIT 6`);
    parts.push("");
    parts.push("Top services:");
    top.forEach((r) => parts.push("  " + r.service + "  $" + Number(r.cost).toLocaleString("en-US", { maximumFractionDigits: 2 })));
  } catch (err) {
    console.error("[reports] cost query failed:", err);
  }

  if (section === "customers") {
    try {
      const customers = await listCustomerStats();
      parts.push("");
      parts.push("Customers:");
      customers.forEach((c) =>
        parts.push("  " + c.name + "  $" + c.costMonth.toLocaleString("en-US", { maximumFractionDigits: 0 }) + "/mo  " + c.health)
      );
    } catch (err) {
      console.error("[reports] customers failed:", err);
    }
  }

  if (section === "events") {
    const events = await eventCostsAsync();
    parts.push("");
    parts.push("Recent events:");
    events.slice(0, 10).forEach((e) =>
      parts.push("  [" + e.type + "] " + e.customer + "  " + e.summary)
    );
  }

  if (section === "planned-events") {
    try {
      await appendPlannedEventsText(parts, days);
    } catch (err) {
      console.error("[reports] planned events failed:", err);
    }
  }

  if (section === "capacity") {
    try {
      const { capacityFleet } = await import("@/lib/capacity");
      const fleet = await capacityFleet();
      const summary = fleet.summary;
      parts.push("");
      parts.push("Capacity:");
      parts.push("  Avg utilization: " + summary.avgUtilization + "%");
      parts.push("  Headroom: " + summary.avgHeadroom + "%");
      parts.push("  At-risk assets: " + summary.atRisk);
      parts.push("  Projected peak: " + summary.projectedPeak + "%");
    } catch (err) {
      console.error("[reports] capacity failed:", err);
    }
  }

  return parts.join("\n");
}

function periodDays(period: string): number {
  return period === "30d" ? 30 : period === "1d" ? 1 : 7;
}

async function plannedEventsReportData(days: number) {
  const { listPlannedEvents } = await import("@/lib/calendar");
  const { analyzePlannedEvents } = await import("@/lib/event-calendar");
  const now = Date.now();
  const events = await listPlannedEvents({
    fromIso: new Date(now - days * 86400000).toISOString(),
    toIso: new Date(now + 90 * 86400000).toISOString(),
    limit: 5000,
  });
  const pastMapped = events
    .filter((e) => e.status === "past" && e.customer && e.customer !== "Unmapped" && e.customer !== "__IGNORE__")
    .slice(0, 500);
  const costs = await analyzePlannedEvents(pastMapped);
  return { events, costs };
}

async function appendPlannedEventsText(parts: string[], days: number): Promise<void> {
  const { events, costs } = await plannedEventsReportData(days);
  const mapped = events.filter((e) => e.customer && e.customer !== "Unmapped" && e.customer !== "__IGNORE__");
  const totalCost = Object.values(costs).reduce((a, c) => a + (c.incrementalCostUsd ?? 0), 0);
  parts.push("");
  parts.push(`Planned events (${mapped.length} mapped): $${totalCost.toFixed(2)} incremental cost`);
  for (const e of events.slice(0, 15)) {
    const c = costs[e.id];
    parts.push(`  ${e.startsAt}  ${e.customer}  ${e.summary.slice(0, 60)}${c ? `  $${(c.incrementalCostUsd ?? 0).toFixed(2)} incremental` : ""}`);
  }
}

async function buildCsv(section: string, period = "7d"): Promise<string> {
  if (section === "planned-events") {
    const { events, costs } = await plannedEventsReportData(periodDays(period));
    const escape = (v: unknown) => {
      const s = String(v ?? "");
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const lines = [
      "event_id,customer,event,starts_at_utc,ends_at_utc,status,region,expected_traffic,incremental_cost_usd,window_total_usd,event_daily_cost_usd,baseline_covered_cost_usd,unused_baseline_capacity_usd,potential_baseline_cost_usd,hourly_baseline_usd,hourly_scaled_usd,baseline_instances,scaled_instances,mapped_assets,monthly_fleet_spend,cost_source",
    ];
    for (const e of events) {
      const c = costs[e.id];
      const dailyCost = c && (c.windowHours ?? 0) > 0 ? (c.totalCostUsd * 24) / (c.windowHours ?? 1) : null;
      lines.push(
        [
          e.id, e.customer, e.summary, e.startsAt, e.endsAt, e.status, e.region, e.expectedTraffic,
          c ? (c.incrementalCostUsd ?? 0).toFixed(2) : "",
          c ? c.totalCostUsd.toFixed(2) : "",
          dailyCost != null ? dailyCost.toFixed(2) : "",
          c ? (c.baselineCoveredCostUsd ?? Math.max(0, c.totalCostUsd - (c.incrementalCostUsd ?? 0))).toFixed(2) : "",
          c ? (c.unusedBaselineUsd ?? 0).toFixed(2) : "",
          c ? (c.baselineCostUsd ?? 0).toFixed(2) : "",
          c ? (c.hourlyBaselineUsd ?? 0).toFixed(4) : "",
          c ? (c.hourlyScaledUsd ?? 0).toFixed(4) : "",
          c ? String(c.baselineInstances ?? 0) : "",
          c ? String(c.scaledInstances ?? 0) : "",
          c ? String(c.mappedAssetsCount ?? 0) : "",
          c ? (c.monthlyFleetSpend ?? 0).toFixed(2) : "",
          c ? c.costSource : "",
        ].map(escape).join(",")
      );
    }
    return lines.join("\r\n");
  }
  const events = await eventCostsAsync();
  const lines = ["time,current,previous,change"];
  if (section === "events") {
    events.forEach((e) => {
      lines.push(
        String(e.startedAt).slice(0, 16) + "," + e.costImpact + "," + 0 + "," + 100 + "%"
      );
    });
  }
  return lines.join("\n");
}

function outboxIdFor(scheduleId: string, to: string): string {
  return "mail_" + scheduleId.replace(/[^a-z0-9]/gi, "").slice(0, 6) + "_" + to.replace(/[^a-z0-9]/gi, "_");
}

async function enqueueDelivery(schedule: ReportSchedule, subject: string, body: string) {
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  for (const to of schedule.recipients) {
    if (!to) continue;
    const outboxId = outboxIdFor(schedule.id, to);
    await clickhouse.command({
      query: `
        INSERT INTO eventscale.email_outbox (id, schedule_id, to_address, subject, body, status, transport, created_at)
        VALUES ('${outboxId}', '${esc(schedule.id)}', '${esc(to)}',
                '${esc(subject)}', '${esc(body)}', 'queued', 'smtp', '${now}')`,
    });
  }
}

export async function runReportSchedule(id: string): Promise<{ ok: boolean; status: string; detail?: string }> {
  const schedules = await listReportSchedules();
  const schedule = schedules.find((s) => s.id === id);
  if (!schedule) return { ok: false, status: "not_found", detail: "schedule not found" };

  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  try {
    const subject = schedule.name + " (" + schedule.period + ")";
    let body: string;
    let attachments: EmailAttachment[] = [];
    if (schedule.format === "CSV") {
      body = await buildCsv(schedule.section, schedule.period);
    } else if (schedule.format === "PDF") {
      const text = await buildText(schedule.section, schedule.period);
      const pdf = await generatePdfReport({
        title: schedule.name,
        section: schedule.section,
        period: schedule.period,
      });
      body = `PDF report attached: ${pdf.filename}\n\n${text}`;
      attachments = [{ filename: pdf.filename, contentType: "application/pdf", data: pdf.buffer }];
    } else {
      body = await buildText(schedule.section, schedule.period);
    }
    await enqueueDelivery(schedule, subject, body);

    let status = "delivered";
    let detail = "queued " + schedule.recipients.length + " email(s)";
    const smtpConfig = await readSmtpConfigFromStore();
    for (const to of schedule.recipients) {
      const res = await sendEmail({ to, subject, body, attachments }, smtpConfig);
      const outboxKey = outboxIdFor(schedule.id, to);
      const outboxStatus = res.sent ? "delivered" : "failed";
      const outboxError = res.sent ? "" : (res.reason || "");
      await clickhouse.command({
        query: `ALTER TABLE eventscale.email_outbox UPDATE status = '${outboxStatus}', error = '${esc(outboxError)}', sent_at = '${now}' WHERE id = '${outboxKey}'`,
      });
      status = res.sent ? "delivered" : "smtp_unavailable";
      if (!res.sent) detail = res.reason || "send failed";
    }
    if (schedule.recipients.length === 0) {
      status = "queued";
      detail = "no recipients configured";
    }

    await clickhouse.command({
      query: `ALTER TABLE eventscale.report_schedules UPDATE last_run_at = '${now}', last_status = '${status}' WHERE id = '${id}'`,
    });
    return { ok: true, status, detail };
  } catch (err) {
    await clickhouse.command({
      query: `ALTER TABLE eventscale.report_schedules UPDATE last_run_at = '${now}', last_status = 'error' WHERE id = '${id}'`,
    });
    return { ok: false, status: "error", detail: err instanceof Error ? err.message : String(err) };
  }
}

export async function listEmailOutbox(): Promise<OutboxItem[]> {
  try {
    const rows = await queryRows("SELECT * FROM eventscale.email_outbox ORDER BY created_at DESC LIMIT 50");
    return rows.map((r) => ({
      id: r.id,
      scheduleId: r.schedule_id,
      toAddress: r.to_address,
      subject: r.subject,
      status: r.status,
      transport: r.transport || "smtp",
      error: r.error || "",
      createdAt: r.created_at,
      sentAt: r.sent_at || null,
    }));
  } catch (err) {
    console.error("[reports] outbox list failed:", err);
    return [];
  }
}
