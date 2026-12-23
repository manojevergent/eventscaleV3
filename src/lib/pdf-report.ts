import { readFile } from "fs/promises";
import path from "path";
import { clickhouse } from "@/lib/clickhouse";
import { listDetectedAnomalies, type DetectedAnomaly } from "@/lib/anomaly";
import { attributedHourlyCost, aggregateAttributed } from "@/lib/attributed-cost";
import { listCustomerStats, type CustomerStats } from "@/lib/customers";
import type { PlannedEvent } from "@/lib/calendar";
import type { CapacityFleet } from "@/lib/capacity";
import { ReportTemplate, type ReportMetricCard, type ReportTableColumn } from "@/lib/pdf-report-template";

export interface PdfReportInput {
  title?: string;
  subtitle?: string;
  section?: string;
  period?: string;
  generatedAt?: Date;
}

export interface PdfReportResult {
  buffer: Buffer;
  filename: string;
  title: string;
  dateRange: string;
  section: string;
  period: string;
  pageCount: number;
}

const SECTION_LABEL: Record<string, string> = {
  overview: "FinOps report",
  events: "Events report",
  "planned-events": "Planned events report",
  capacity: "Capacity report",
  customers: "Customer report",
};

const SECTION_SUBTITLE: Record<string, string> = {
  overview: "Shared cloud FinOps numbers, produced by EventScale",
  events: "Detected event and anomaly analysis, produced by EventScale",
  "planned-events": "Planned event forecast and cost windows, produced by EventScale",
  capacity: "Cloud capacity and utilization forecast, produced by EventScale",
  customers: "Customer cost, traffic and reliability, produced by EventScale",
};

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function fmtMoney(n: number): string {
  return "$" + round2(n).toLocaleString("en-US", { maximumFractionDigits: 0 });
}

function fmtMoneyExact(n: number): string {
  return "$" + round2(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtPct(n: number, digits = 1): string {
  return (n >= 0 ? "+" : "") + round2(n).toFixed(digits) + "%";
}

function dayLabel(d: Date): string {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

function dateRangeFor(days: number, end: Date): { start: Date; end: Date; label: string } {
  const endDate = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate()));
  const start = new Date(endDate.getTime() - Math.max(0, days - 1) * 86400000);
  return { start, end: endDate, label: `${dayLabel(start)} - ${dayLabel(endDate)}` };
}

function shortDate(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value.includes("T") ? value : value.replace(" ", "T") + "Z");
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 10);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

async function queryRows<T>(sql: string): Promise<T[]> {
  try {
    const res = await clickhouse.query({ query: sql, format: "JSONEachRow" });
    return (await res.json()) as T[];
  } catch (err) {
    console.error("[pdf-report] query failed:", err);
    return [];
  }
}

interface CostData {
  days: number;
  total: number;
  previous: number;
  changePct: number;
  dailyAvg: number;
  projected30d: number;
  services: Array<{ service: string; cur: number; prev: number; share: number; changePct: number }>;
  regions: Array<{ region: string; cost: number; share: number }>;
  anomalies: DetectedAnomaly[];
  customers: Array<{ name: string; cost: number }>;
  customerStats: CustomerStats[];
}

async function loadCostData(days: number, end: Date): Promise<CostData> {
  const endMs = end.getTime();
  const fromMs = endMs - days * 86400000;
  const [totalsRows, serviceRows, regionRows, anomalies, attributedRows, customerStats] = await Promise.all([
    queryRows<{ cur: string; prev: string }>(`
      SELECT
        sumIf(cost_usd, timestamp >= now() - INTERVAL ${days} DAY) AS cur,
        sumIf(cost_usd, timestamp >= now() - INTERVAL ${days * 2} DAY AND timestamp < now() - INTERVAL ${days} DAY) AS prev
      FROM eventscale.resource_cost
      WHERE timestamp >= now() - INTERVAL ${days * 2} DAY
    `),
    queryRows<{ service: string; cur: string; prev: string }>(`
      SELECT service,
        sumIf(cost_usd, timestamp >= now() - INTERVAL ${days} DAY) AS cur,
        sumIf(cost_usd, timestamp >= now() - INTERVAL ${days * 2} DAY AND timestamp < now() - INTERVAL ${days} DAY) AS prev
      FROM eventscale.resource_cost
      WHERE timestamp >= now() - INTERVAL ${days * 2} DAY
      GROUP BY service
      ORDER BY cur DESC
      LIMIT 12
    `),
    queryRows<{ region: string; cur: string }>(`
      SELECT region, sum(cost_usd) AS cur
      FROM eventscale.resource_cost
      WHERE timestamp >= now() - INTERVAL ${days} DAY
      GROUP BY region
      ORDER BY cur DESC
      LIMIT 10
    `),
    listDetectedAnomalies().catch(() => [] as DetectedAnomaly[]),
    attributedHourlyCost({ fromMs, toMs: endMs }).catch(() => []),
    listCustomerStats().catch(() => [] as CustomerStats[]),
  ]);

  const total = round2(Number(totalsRows[0]?.cur) || 0);
  const previous = round2(Number(totalsRows[0]?.prev) || 0);
  const changePct = previous ? round2(((total - previous) / previous) * 100) : total > 0 ? 100 : 0;

  const servicesRaw = serviceRows.map((r) => ({
    service: r.service || "Unknown",
    cur: round2(Number(r.cur) || 0),
    prev: round2(Number(r.prev) || 0),
  }));
  const services = servicesRaw.map((r) => ({
    ...r,
    share: total ? round2((r.cur / total) * 100) : 0,
    changePct: r.prev ? round2(((r.cur - r.prev) / r.prev) * 100) : r.cur > 0 ? 100 : 0,
  }));

  const regions = regionRows.map((r) => ({
    region: r.region || "global",
    cost: round2(Number(r.cur) || 0),
    share: total ? round2(((Number(r.cur) || 0) / total) * 100) : 0,
  }));

  const customers = aggregateAttributed(attributedRows, "customer", 8).map((r) => ({
    name: r.key,
    cost: round2(r.cost),
  }));

  return {
    days,
    total,
    previous,
    changePct,
    dailyAvg: round2(total / Math.max(1, days)),
    projected30d: round2((total / Math.max(1, days)) * 30),
    services,
    regions,
    anomalies,
    customers,
    customerStats,
  };
}

const SERVICE_SHORT: Record<string, string> = {
  "Amazon Elastic Compute Cloud - Compute": "Amazon EC2",
  "Amazon Elastic Compute Cloud": "Amazon EC2",
  "Amazon Relational Database Service": "Amazon RDS",
  "Amazon Simple Storage Service": "Amazon S3",
  "Amazon Elastic Load Balancing": "Elastic Load Balancing",
  "AmazonCloudWatch": "Amazon CloudWatch",
  "Amazon Virtual Private Cloud": "Amazon VPC",
  "Amazon Elastic Container Service": "Amazon ECS",
  "Amazon Simple Notification Service": "Amazon SNS",
  "Amazon Simple Queue Service": "Amazon SQS",
};

function shortService(name: string): string {
  return SERVICE_SHORT[name] || name;
}

function fmtTraffic(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1_000) return Math.round(n / 1_000) + "k";
  return String(Math.round(n));
}

const ANOMALY_COLUMNS: ReportTableColumn[] = [
  { header: "Customer", width: 0.20 },
  { header: "Type", width: 0.15 },
  { header: "Region", width: 0.15 },
  { header: "Severity", width: 0.11, align: "center" },
  { header: "Incremental cost", width: 0.17, align: "right" },
  { header: "Started", width: 0.22 },
];

function anomalyRows(anomalies: DetectedAnomaly[], limit = 15): string[][] {
  return anomalies.slice(0, limit).map((a) => [
    a.customer || "—",
    (a.type || "anomaly").replace(/-/g, " "),
    a.region || "global",
    a.severity || "—",
    fmtMoney(a.incrementalCost),
    shortDate(a.startedAt),
  ]);
}

const SERVICE_COLUMNS: ReportTableColumn[] = [
  { header: "Service", width: 0.40 },
  { header: "Period cost", width: 0.15, align: "right" },
  { header: "Share", width: 0.11, align: "right" },
  { header: "Prior period", width: 0.16, align: "right" },
  { header: "Change", width: 0.18, align: "right" },
];

function serviceRows(data: CostData, limit = 10): string[][] {
  return data.services.slice(0, limit).map((s) => [
    shortService(s.service),
    fmtMoney(s.cur),
    s.share.toFixed(1) + "%",
    fmtMoney(s.prev),
    fmtPct(s.changePct),
  ]);
}

const REGION_COLUMNS: ReportTableColumn[] = [
  { header: "Region", width: 0.40 },
  { header: "Period cost", width: 0.20, align: "right" },
  { header: "Share", width: 0.16, align: "right" },
  { header: "Daily average", width: 0.24, align: "right" },
];

function regionRows(data: CostData, limit = 10): string[][] {
  return data.regions.slice(0, limit).map((r) => [
    r.region,
    fmtMoney(r.cost),
    r.share.toFixed(1) + "%",
    fmtMoney(r.cost / Math.max(1, data.days)),
  ]);
}

const CUSTOMER_COLUMNS: ReportTableColumn[] = [
  { header: "Customer", width: 0.50 },
  { header: "Attributed cost", width: 0.26, align: "right" },
  { header: "Share", width: 0.24, align: "right" },
];

function customerRows(data: CostData, limit = 10): string[][] {
  return data.customers.slice(0, limit).map((c) => [
    c.name,
    fmtMoney(c.cost),
    data.total ? ((c.cost / data.total) * 100).toFixed(1) + "%" : "—",
  ]);
}

interface ReportExtras {
  plannedEvents: PlannedEvent[];
  plannedCosts: Record<string, { incrementalCostUsd?: number; totalCostUsd?: number }>;
  fleet: CapacityFleet | null;
}

function buildCards(section: string, data: CostData, extras: ReportExtras): ReportMetricCard[] {
  const top = data.services[0];
  const anomalyTotal = data.anomalies.reduce((s, a) => s + (a.incrementalCost || 0), 0);
  const topServiceSub = top ? `${fmtMoney(top.cur)} · ${top.share.toFixed(1)}% of spend` : "no spend rows";
  const dayWord = data.days === 1 ? "day" : "days";

  if (section === "events") {
    const high = data.anomalies.filter((a) => a.severity === "high").length;
    const avgDelta = data.anomalies.length
      ? data.anomalies.reduce((s, a) => s + (a.deltaPct || 0), 0) / data.anomalies.length
      : 0;
    return [
      { label: "Detected events", value: String(data.anomalies.length), sub: "in the anomaly ledger" },
      { label: "High severity", value: String(high), sub: "need attention" },
      { label: "Incremental cost", value: fmtMoney(anomalyTotal), sub: "attributed impact" },
      { label: "Average delta", value: fmtPct(avgDelta), sub: "vs baseline" },
      { label: "Period spend", value: fmtMoney(data.total), sub: `last ${data.days} ${dayWord}` },
      { label: "Top service", value: top ? shortService(top.service) : "—", sub: topServiceSub },
    ];
  }

  if (section === "planned-events") {
    const mapped = extras.plannedEvents.filter((e) => e.customer && e.customer !== "Unmapped" && e.customer !== "__IGNORE__");
    const upcoming = extras.plannedEvents.filter((e) => e.status === "upcoming").length;
    const active = extras.plannedEvents.filter((e) => e.status === "active").length;
    const past = extras.plannedEvents.filter((e) => e.status === "past").length;
    const peak = extras.plannedEvents.reduce((m, e) => Math.max(m, e.expectedTraffic || 0), 0);
    return [
      { label: "Planned events", value: String(extras.plannedEvents.length), sub: `${mapped.length} mapped customer(s)` },
      { label: "Upcoming", value: String(upcoming), sub: "scheduled ahead" },
      { label: "Active now", value: String(active), sub: "in progress" },
      { label: "Completed", value: String(past), sub: "past events" },
      { label: "Peak expected traffic", value: fmtTraffic(peak) + "/min", sub: "across calendar events" },
      { label: "Period spend", value: fmtMoney(data.total), sub: `last ${data.days} ${dayWord}` },
    ];
  }

  if (section === "capacity" && extras.fleet) {
    const s = extras.fleet.summary;
    return [
      { label: "Average utilization", value: `${s.avgUtilization}%`, sub: "fleet, 30d forecast" },
      { label: "Average headroom", value: `${s.avgHeadroom}%`, sub: "below peak ceiling" },
      { label: "At-risk assets", value: String(s.atRisk), sub: `${s.critical} critical` },
      { label: "Projected peak", value: `${s.projectedPeak}%`, sub: "next 30 days" },
      { label: "Assets in fleet", value: String(s.assets), sub: `${fmtMoney(s.currentCost)} cost 30d` },
      { label: "Top service", value: top ? shortService(top.service) : "—", sub: topServiceSub },
    ];
  }

  if (section === "customers") {
    const stats = data.customerStats;
    const callsPerMin = stats.reduce((s, c) => s + (c.callsPerMin || 0), 0);
    const avgLatency = stats.length ? stats.reduce((s, c) => s + (c.avgLatencyMs || 0), 0) / stats.length : 0;
    const unhealthy = stats.filter((c) => c.health !== "healthy").length;
    return [
      { label: "Tracked customers", value: String(stats.length), sub: "in traffic metrics" },
      { label: "Total calls / min", value: fmtTraffic(callsPerMin), sub: "average rate" },
      { label: "Avg latency", value: avgLatency.toFixed(1) + " ms", sub: "across customers" },
      { label: "Needs attention", value: String(unhealthy), sub: "degraded or critical" },
      { label: "Period spend", value: fmtMoney(data.total), sub: `last ${data.days} ${dayWord}` },
      { label: "Top service", value: top ? shortService(top.service) : "—", sub: topServiceSub },
    ];
  }

  return [
    { label: "Total spend", value: fmtMoney(data.total), sub: `last ${data.days} ${dayWord}` },
    { label: "Daily average", value: fmtMoney(data.dailyAvg), sub: "per day" },
    { label: "Projected 30d", value: fmtMoney(data.projected30d), sub: "run rate" },
    { label: "Period change", value: fmtPct(data.changePct), sub: `vs prior ${data.days} ${dayWord}` },
    { label: "Cost anomalies", value: String(data.anomalies.length), sub: `${fmtMoney(anomalyTotal)} incremental` },
    { label: "Top service", value: top ? shortService(top.service) : "—", sub: topServiceSub },
  ];
}

async function loadExtras(section: string, end: Date): Promise<ReportExtras> {
  const extras: ReportExtras = { plannedEvents: [], plannedCosts: {}, fleet: null };
  if (section === "planned-events") {
    try {
      const { listPlannedEvents } = await import("@/lib/calendar");
      const { analyzePlannedEvents } = await import("@/lib/event-calendar");
      const events = await listPlannedEvents({
        fromIso: new Date(end.getTime() - 90 * 86400000).toISOString(),
        toIso: new Date(end.getTime() + 90 * 86400000).toISOString(),
        limit: 200,
      });
      extras.plannedEvents = events;
      const pastMapped = events
        .filter((e) => e.status === "past" && e.customer && e.customer !== "Unmapped" && e.customer !== "__IGNORE__")
        .slice(0, 100);
      if (pastMapped.length) {
        const costs = await analyzePlannedEvents(pastMapped);
        extras.plannedCosts = costs as unknown as ReportExtras["plannedCosts"];
      }
    } catch (err) {
      console.error("[pdf-report] planned events failed:", err);
    }
  }
  if (section === "capacity") {
    try {
      const { capacityFleet } = await import("@/lib/capacity");
      extras.fleet = await capacityFleet();
    } catch (err) {
      console.error("[pdf-report] capacity failed:", err);
    }
  }
  return extras;
}

export async function generatePdfReport(input: PdfReportInput = {}): Promise<PdfReportResult> {
  const rawSection = String(input.section || "overview");
  const section = SECTION_LABEL[rawSection] ? rawSection : "overview";
  const period = input.period === "30d" || input.period === "1d" ? input.period : "7d";
  const days = period === "30d" ? 30 : period === "1d" ? 1 : 7;
  const generatedAt = input.generatedAt || new Date();
  const range = dateRangeFor(days, generatedAt);

  const data = await loadCostData(days, generatedAt);
  const extras = await loadExtras(section, generatedAt);
  const titleBase = (input.title || `EventScale ${SECTION_LABEL[section]}`).trim();
  const templateTitle = `${titleBase} - ${range.label}`;
  const subtitle = input.subtitle || SECTION_SUBTITLE[section] || SECTION_SUBTITLE.overview;

  const publicDir = path.join(process.cwd(), "public", "report");
  const [logoBuf, watermarkBuf] = await Promise.all([
    readFile(path.join(publicDir, "evergent-logo.jpg")),
    readFile(path.join(publicDir, "evergent-cover-watermark.jpg")),
  ]);
  const logoDataUrl = `data:image/jpeg;base64,${logoBuf.toString("base64")}`;
  const watermarkDataUrl = `data:image/jpeg;base64,${watermarkBuf.toString("base64")}`;

  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "pt", format: "letter", orientation: "portrait" });
  doc.setProperties({
    title: templateTitle,
    author: "Evergent Technologies, Inc.",
    creator: "EventScale",
    subject: subtitle,
  });
  const template = new ReportTemplate(doc, {
    title: templateTitle,
    dateRange: range.label,
    subtitle,
    generatedAt,
    logoDataUrl,
    watermarkDataUrl,
  });
  template.addContentPage();

  const sectionWord = section === "overview" ? "cost, events + optimization" : section.replace("-", " ");
  template.addSectionTitle(1, "At a glance", `${range.label} (UTC), ${sectionWord}.`);
  template.addMetricCards(buildCards(section, data, extras));
  renderSectionBody(template, section, data, extras, range.label, 2);

  const buffer = template.finalize();
  const slug = section.replace(/[^a-z0-9]+/gi, "-");
  return {
    buffer,
    filename: `eventscale-${slug}-report-${period}.pdf`,
    title: templateTitle,
    dateRange: range.label,
    section,
    period,
    pageCount: doc.getNumberOfPages(),
  };
}

function beginSection(t: ReportTemplate, no: number, title: string) {
  t.addSpacer(18);
  t.addSectionTitle(no, title);
}

function renderSectionBody(
  t: ReportTemplate,
  section: string,
  data: CostData,
  extras: ReportExtras,
  rangeLabel: string,
  startNo: number
) {
  let no = startNo;
  if (section === "events") {
    beginSection(t, no++, "Detected events and anomalies");
    t.addTable(ANOMALY_COLUMNS, anomalyRows(data.anomalies, 15), "No detected anomalies in the current ledger.");
    beginSection(t, no++, "Spend by service");
    t.addTable(SERVICE_COLUMNS, serviceRows(data));
    beginSection(t, no++, "Spend by region");
    t.addTable(REGION_COLUMNS, regionRows(data));
    return;
  }

  if (section === "planned-events") {
    renderPlannedEvents(t, no++, data, extras, rangeLabel);
    beginSection(t, no++, "Spend by service");
    t.addTable(SERVICE_COLUMNS, serviceRows(data));
    return;
  }

  if (section === "capacity") {
    renderCapacity(t, no, data, extras);
    return;
  }

  if (section === "customers") {
    beginSection(t, no++, "Top customers by attributed spend");
    t.addTable(CUSTOMER_COLUMNS, customerRows(data, 10), "No customer attribution is available for this period.");
    renderCustomerTraffic(t, no++, data);
    beginSection(t, no++, "Spend by service");
    t.addTable(SERVICE_COLUMNS, serviceRows(data));
    return;
  }

  beginSection(t, no++, "Spend by service");
  t.addTable(SERVICE_COLUMNS, serviceRows(data));
  beginSection(t, no++, "Spend by region");
  t.addTable(REGION_COLUMNS, regionRows(data));
  beginSection(t, no++, "Top customers by attributed spend");
  t.addTable(CUSTOMER_COLUMNS, customerRows(data, 8), "No customer attribution is available for this period.");
  beginSection(t, no++, "Recent anomalies");
  t.addTable(ANOMALY_COLUMNS, anomalyRows(data.anomalies, 15), "No detected anomalies in the current ledger.");
}

const PLANNED_COLUMNS: ReportTableColumn[] = [
  { header: "Event", width: 0.30 },
  { header: "Customer", width: 0.17 },
  { header: "Region", width: 0.13 },
  { header: "Starts (UTC)", width: 0.17 },
  { header: "Traffic / min", width: 0.12, align: "right" },
  { header: "Incremental cost", width: 0.15, align: "right" },
];

function renderPlannedEvents(t: ReportTemplate, no: number, data: CostData, extras: ReportExtras, rangeLabel: string) {
  beginSection(t, no, "Planned events and incremental cost");
  void data;
  void rangeLabel;
  const priority: Record<string, number> = { upcoming: 0, active: 1, past: 2 };
  const events = [...extras.plannedEvents].sort((a, b) => {
    const pa = priority[a.status] ?? 3;
    const pb = priority[b.status] ?? 3;
    if (pa !== pb) return pa - pb;
    return String(a.startsAt).localeCompare(String(b.startsAt));
  });
  const rows = events.slice(0, 20).map((e) => {
    const cost = extras.plannedCosts[e.id]?.incrementalCostUsd;
    const region = e.region || "—";
    return [
      e.summary || "(untitled event)",
      e.customer || "Unmapped",
      region,
      String(e.startsAt || "").slice(0, 16).replace("T", " "),
      e.expectedTraffic ? fmtTraffic(e.expectedTraffic) + "/min" : "—",
      cost != null ? fmtMoney(Number(cost) || 0) : "—",
    ];
  });
  t.addTable(PLANNED_COLUMNS, rows, "No planned events found in the calendar ledger.");
}

const CAPACITY_SERVICE_COLUMNS: ReportTableColumn[] = [
  { header: "Service", width: 0.42 },
  { header: "Assets", width: 0.16, align: "right" },
  { header: "At risk", width: 0.16, align: "right" },
  { header: "Avg utilization", width: 0.26, align: "right" },
];

const SCALE_PLAN_COLUMNS: ReportTableColumn[] = [
  { header: "Asset", width: 0.27 },
  { header: "Service", width: 0.19 },
  { header: "Region", width: 0.14 },
  { header: "Action", width: 0.15 },
  { header: "Peak util", width: 0.12, align: "right" },
  { header: "Est impact", width: 0.13, align: "right" },
];

function renderCapacity(t: ReportTemplate, no: number, data: CostData, extras: ReportExtras) {
  beginSection(t, no++, "Utilization by service");
  if (!extras.fleet) {
    t.addParagraph("Capacity data is not available for the current fleet snapshot.");
    return;
  }
  const serviceRowsCap = extras.fleet.byService.slice(0, 12).map((s) => [
    s.key || "—",
    String(s.count),
    String(s.atRisk),
    `${s.avgUtilization}%`,
  ]);
  t.addTable(CAPACITY_SERVICE_COLUMNS, serviceRowsCap, "No fleet utilization rows are available.");

  beginSection(t, no++, "Recommended scale plans");
  const planRows = extras.fleet.plans.slice(0, 12).map((p) => [
    p.name || "—",
    p.service || "—",
    p.region || "—",
    (p.action || "—").replace(/-/g, " "),
    `${Math.round(p.peakUtilization)}%`,
    fmtMoney(p.estImpact),
  ]);
  t.addTable(SCALE_PLAN_COLUMNS, planRows, "No at-risk assets require scaling for this window.");
  void data;
}

const CUSTOMER_TRAFFIC_COLUMNS: ReportTableColumn[] = [
  { header: "Customer", width: 0.28 },
  { header: "Region", width: 0.18 },
  { header: "Calls / min", width: 0.14, align: "right" },
  { header: "Latency ms", width: 0.14, align: "right" },
  { header: "Error %", width: 0.12, align: "right" },
  { header: "Health", width: 0.14, align: "center" },
];

function renderCustomerTraffic(t: ReportTemplate, no: number, data: CostData) {
  beginSection(t, no, "Customer traffic and reliability");
  const rows = [...data.customerStats]
    .sort((a, b) => (b.callsPerMin || 0) - (a.callsPerMin || 0))
    .slice(0, 15)
    .map((c) => [
      c.name || "—",
      c.region || "—",
      fmtTraffic(c.callsPerMin || 0),
      (c.avgLatencyMs || 0).toFixed(1),
      `${(c.errorRatePct || 0).toFixed(2)}%`,
      c.health || "—",
    ]);
  t.addTable(CUSTOMER_TRAFFIC_COLUMNS, rows, "No customer traffic metrics are available for this period.");
}

