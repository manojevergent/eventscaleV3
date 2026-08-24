import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/guard";
import { clickhouse } from "@/lib/clickhouse";
import { listCustomerStats } from "@/lib/customers";
import { eventCostsAsync } from "@/lib/events";

async function queryOne(sql: string): Promise<string> {
  try {
    const result = await clickhouse.query({ query: sql, format: "JSONEachRow" });
    const rows = (await result.json()) as Array<Record<string, string>>;
    if (rows.length > 0) return rows[0]["v"];
  } catch (err) {
    console.error("[pdf] query failed:", err);
  }
  return "0";
}

interface PdfBlock {
  total30d: number;
  dailyAvg: number;
  forecast30d: number;
  events: number;
  topServices: Array<{ service: string; cost: number }>;
  topCustomers: Array<{ name: string; cost: number }>;
}

async function buildSummary(days: number): Promise<PdfBlock> {
  const [total, forecast] = await Promise.all([
    queryOne(`
      SELECT toString(sum(cost_usd)) AS v
      FROM eventscale.resource_cost
      WHERE timestamp >= now() - INTERVAL ${days} DAY`),
    queryOne(`
      SELECT toString(sum(cost_usd) / ${Math.max(1, days)} * 30) AS v
      FROM eventscale.resource_cost
      WHERE timestamp >= now() - INTERVAL ${days} DAY`),
  ]);

  let topServices: Array<{ service: string; cost: number }> = [];
  try {
    const result = await clickhouse.query({
      query: `
        SELECT service, sum(cost_usd) AS cost
        FROM eventscale.resource_cost
        WHERE timestamp >= now() - INTERVAL ${days} DAY
        GROUP BY service ORDER BY cost DESC LIMIT 5`,
      format: "JSONEachRow",
    });
    const rows = (await result.json()) as Array<{ service: string; cost: string }>;
    topServices = rows.map((r) => ({ service: r.service, cost: Math.round(Number(r.cost) * 100) / 100 }));
  } catch {
    topServices = [];
  }

  const customers = await listCustomerStats();
  const topCustomers = customers
    .slice()
    .sort((a, b) => b.costMonth - a.costMonth)
    .slice(0, 5)
    .map((c) => ({ name: c.name, cost: Math.round(c.costMonth * 100) / 100 }));

  return {
    total30d: Math.round(Number(total) * 100) / 100,
    dailyAvg: Math.round((Number(total) / Math.max(1, days)) * 100) / 100,
    forecast30d: Math.round(Number(forecast) * 100) / 100,
    events: (await eventCostsAsync()).length,
    topServices,
    topCustomers,
  };
}

function money(n: number): string {
  return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function minimalPdf(text: string): Buffer {
  const lines = text.split("\n");
  let content = "BT\n/F1 11 Tf\n";
  lines.forEach((line, i) => {
    if (line.length > 100) line = line.slice(0, 100);
    content += "14 " + (742 - i * 15) + " Td\n(" + line + ") Tj\n";
  });
  content += "ET\n";
  const stream = "0 0 612 792 re f\n0.15 0.3 0.7 rg\n" + content + "0 g\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> /ProcSet [/PDF /Text] >> /Contents 4 0 R >>",
    "<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((obj, i) => {
    offsets.push(pdf.length);
    pdf += i + 1 + " 0 obj\n" + obj + "\nendobj\n";
  });
  const xref = pdf.length;
  pdf += "xref\n0 " + (objects.length + 1) + "\n0000000000 65535 f \n";
  for (const off of offsets) {
    pdf += String(off).padStart(10, "0") + " 00000 n \n";
  }
  pdf += "trailer\n<< /Size " + (objects.length + 1) + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF";
  return Buffer.from(pdf, "latin1");
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(request, "export.pdf");
  if (guard.denied) return guard.denied;
  try {
    const body = await request.json().catch(() => ({}));
    const section = String(body.section || "overview");
    const period = String(body.period || "1d");
    const days = period === "30d" ? 30 : period === "7d" ? 7 : 1;
    const generated = new Date().toISOString();
    const summary = await buildSummary(days);

    const lines = [
      "EventScale Intelligence Report",
      "Section: " + section + "   |   Period: " + period,
      "Generated: " + generated,
      "",
      "Executive Summary",
      "  Total spend (" + days + "d):      " + money(summary.total30d),
      "  Daily average:                " + money(summary.dailyAvg),
      "  Projected monthly spend:      " + money(summary.forecast30d),
      "  Recorded events:              " + summary.events,
      "",
      "Top services by spend",
      ...summary.topServices.map((s) => "  " + s.service.padEnd(22) + money(s.cost)),
      "",
      "Top customers by estimated cost",
      ...summary.topCustomers.map((c) => "  " + c.name.padEnd(22) + money(c.cost)),
    ];

    let buffer: Buffer;
    try {
      const { jsPDF } = await import("jspdf");
      const doc = new jsPDF();
      doc.setFontSize(20);
      doc.text("EventScale Intelligence Report", 20, 24);
      doc.setFontSize(11);
      doc.text("Section: " + section + "  |  Period: " + period, 20, 36);
      doc.text("Generated: " + generated, 20, 44);

      doc.setFontSize(13);
      doc.text("Executive Summary", 20, 62);
      doc.setFontSize(11);
      doc.text("Total spend (" + days + "d): " + money(summary.total30d), 20, 74);
      doc.text("Daily average: " + money(summary.dailyAvg), 20, 82);
      doc.text("Projected monthly spend: " + money(summary.forecast30d), 20, 90);
      doc.text("Recorded events: " + summary.events, 20, 98);

      doc.setFontSize(13);
      doc.text("Top services by spend", 20, 116);
      doc.setFontSize(11);
      summary.topServices.forEach((s, i) => doc.text("  " + s.service + ": " + money(s.cost), 20, 128 + i * 10));

      doc.setFontSize(13);
      doc.text("Top customers by estimated cost", 20, 186);
      doc.setFontSize(11);
      summary.topCustomers.forEach((c, i) => doc.text("  " + c.name + ": " + money(c.cost), 20, 198 + i * 10));

      buffer = Buffer.from(doc.output("arraybuffer") as ArrayBuffer);
    } catch (e) {
      console.error("[pdf] jsPDF unavailable, using minimal renderer:", e);
      buffer = minimalPdf(lines.join("\n"));
    }

    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": 'attachment; filename="eventscale-report-' + period + '.pdf"',
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: "PDF export failed", detail: String(err) },
      { status: 500 }
    );
  }
}
