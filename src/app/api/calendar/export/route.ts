// Planned-events cost export (CSV / PDF).
//
// Sits under /api/calendar so the capacity_planner role that owns the
// planned-events dashboard can use it. Exports the same measured, account-wide
// figures the page shows, so a downloaded report always reconciles with the
// Cost Explorer window totals.

import { NextRequest, NextResponse } from "next/server";
import { requireRole, auditLog } from "@/lib/guard";
import { listPlannedEvents, type PlannedEvent } from "@/lib/calendar";
import { analyzePlannedEvents, type EventCostAnalysis } from "@/lib/event-calendar";

interface ExportRow {
  id: string;
  customer: string;
  summary: string;
  status: string;
  starts_at: string;
  ends_at: string;
  window_start: string;
  window_end: string;
  window_hours: number;
  completed: boolean;
  cost_source: string;
  total_cost_usd: number;
  incremental_cost_usd: number;
  baseline_cost_usd: number;
  hourly_baseline_usd: number;
  hourly_scaled_usd: number;
  hourly_incremental_usd: number;
  hourly_mean_usd: number;
  baseline_instances: number;
  scaled_instances: number;
  incremental_instances: number;
  rate_per_instance_usd: number;
  expected_traffic: number;
  monthly_fleet_spend: number;
  mapped_assets: number;
}

function money(n: number): string {
  return "$" + (Number(n) || 0).toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function round4(n: number): number {
  return Math.round((Number(n) || 0) * 10000) / 10000;
}

function toExportRow(ev: PlannedEvent, a: EventCostAnalysis): ExportRow {
  return {
    id: ev.id,
    customer: ev.customer || "Unmapped",
    summary: ev.summary,
    status: ev.status,
    starts_at: ev.startsAt,
    ends_at: ev.endsAt,
    window_start: a.windowStart,
    window_end: a.windowEnd,
    window_hours: a.windowHours,
    completed: a.completed,
    cost_source: a.costSource,
    total_cost_usd: a.totalCostUsd,
    incremental_cost_usd: a.incrementalCostUsd,
    baseline_cost_usd: a.baselineCostUsd,
    hourly_baseline_usd: round4(a.hourlyBaselineUsd),
    hourly_scaled_usd: round4(a.hourlyScaledUsd),
    hourly_incremental_usd: round4(a.hourlyIncrementalUsd),
    hourly_mean_usd: round4(a.hourlyMeanUsd),
    baseline_instances: a.baselineInstances,
    scaled_instances: a.scaledInstances,
    incremental_instances: a.incrementalInstances,
    rate_per_instance_usd: round4(a.ratePerInstanceUsd),
    expected_traffic: ev.expectedTraffic,
    monthly_fleet_spend: a.monthlyFleetSpend,
    mapped_assets: a.mappedAssetsCount,
  };
}

function csvEscape(v: unknown): string {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function toCsv(rows: ExportRow[]): string {
  if (!rows.length) return "";
  const headers = Object.keys(rows[0]) as Array<keyof ExportRow>;
  return [headers.join(","), ...rows.map((r) => headers.map((h) => csvEscape(r[h])).join(","))].join("\n");
}

function summaryRow(rows: ExportRow[]): string {
  const inc = rows.reduce((s, r) => s + (Number(r.incremental_cost_usd) || 0), 0);
  const tot = rows.reduce((s, r) => s + (Number(r.total_cost_usd) || 0), 0);
  const base = rows.reduce((s, r) => s + (Number(r.baseline_cost_usd) || 0), 0);
  const measured = rows.filter((r) => r.cost_source === "ledger-measured").length;
  return (
    rows.length +
    " events | " +
    measured +
    " with measured cost | incremental " +
    money(inc) +
    " | baseline " +
    money(base) +
    " | window total " +
    money(tot)
  );
}

async function buildPdf(rows: ExportRow[], filterLabel: string): Promise<Buffer> {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([
    import("jspdf"),
    import("jspdf-autotable"),
  ]);
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 36;

  // Title block above the table; the table itself starts at startY below it.
  doc.setFontSize(14);
  doc.setFont("helvetica", "bold");
  doc.text("Planned Events - Cost Export", margin, 30);
  doc.setFontSize(9);
  doc.setFont("helvetica", "normal");
  doc.text(
    "Generated " + new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC" + (filterLabel ? "  |  Filter: " + filterLabel : ""),
    margin,
    44
  );
  doc.text(summaryRow(rows), margin, 58);
  doc.setDrawColor(200);
  doc.line(margin, 66, pageWidth - margin, 66);

  if (!rows.length) {
    doc.setFontSize(10);
    doc.text("No events match the current filter.", margin, 92);
    return Buffer.from(doc.output("arraybuffer") as ArrayBuffer);
  }

  autoTable(doc, {
    startY: 80,
    margin: { left: margin, right: margin },
    head: [["Customer", "Status", "Window start (UTC)", "Event", "Total $", "Incremental $", "Baseline $", "Hours"]],
    body: rows.map((r) => [
      r.customer,
      r.status,
      r.window_start.slice(0, 16),
      String(r.summary).slice(0, 45),
      money(r.total_cost_usd),
      money(r.incremental_cost_usd),
      money(r.baseline_cost_usd),
      String(r.window_hours),
    ]),
    theme: "grid",
    styles: {
      fontSize: 7.5,
      cellPadding: 2.5,
      textColor: [30, 30, 30],
      lineColor: [200, 200, 200], // light grey grid borders
      lineWidth: 0.3,
      valign: "middle",
    },
    headStyles: {
      fillColor: [55, 68, 94],
      textColor: 255,
      fontStyle: "bold",
      halign: "left",
    },
    alternateRowStyles: {
      fillColor: [246, 246, 246],
    },
    columnStyles: {
      4: { halign: "right" },
      5: { halign: "right" },
      6: { halign: "right" },
      7: { halign: "right" },
    },
    didDrawPage: () => {
      doc.setFontSize(7.5);
      doc.setFont("helvetica", "normal");
      doc.text(
        "Page " + doc.getNumberOfPages(),
        pageWidth - margin,
        doc.internal.pageSize.getHeight() - 14,
        { align: "right" }
      );
    },
  });

  return Buffer.from(doc.output("arraybuffer") as ArrayBuffer);
}

export async function GET(request: NextRequest) {
  const guard = await requireRole(request, "calendar.events.view");
  if (guard.denied) return guard.denied;

  const format = (request.nextUrl.searchParams.get("format") || "csv").toLowerCase();
  const customer = (request.nextUrl.searchParams.get("customer") || "").trim();
  const status = (request.nextUrl.searchParams.get("status") || "").trim();
  if (format !== "csv" && format !== "pdf") {
    return NextResponse.json({ error: "format must be csv or pdf" }, { status: 400 });
  }

  try {
    const events = await listPlannedEvents();
    const costs = await analyzePlannedEvents(events);

    const rows: ExportRow[] = events
      .filter((ev) => !customer || ev.customer.toLowerCase() === customer.toLowerCase())
      .filter((ev) => !status || ev.status === status)
      .map((ev) => toExportRow(ev, costs[ev.id]));

    const filterLabel = [customer && "customer=" + customer, status && "status=" + status].filter(Boolean).join(", ");

    await auditLog({
      actor: guard.role,
      role: guard.role,
      action: "calendar.events.export",
      resource: "/api/calendar/export",
      detail: format + " | " + rows.length + " rows" + (filterLabel ? " | " + filterLabel : ""),
      ip: request.headers.get("x-forwarded-for") || request.headers.get("x-real-ip") || "",
    }).catch(() => {});

    const stamp = new Date().toISOString().slice(0, 10);
    if (format === "pdf") {
      const buffer = await buildPdf(rows, filterLabel);
      return new NextResponse(new Uint8Array(buffer), {
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="planned-events-cost-${stamp}.pdf"`,
        },
      });
    }

    return new NextResponse("\uFEFF" + toCsv(rows), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="planned-events-cost-${stamp}.csv"`,
      },
    });
  } catch (err) {
    console.error("[calendar/export] failed:", err);
    return NextResponse.json({ error: "Export failed", detail: String(err) }, { status: 500 });
  }
}