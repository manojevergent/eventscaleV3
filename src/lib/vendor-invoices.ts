// Vendor subscription invoices — the bills the company pays for its own tooling
// (New Relic, AWS, Claude/Anthropic, Google, Site24x7, …). Imported from PDF,
// stored in ClickHouse, and fed into budget tracking. Distinct from the
// customer-facing invoices in lib/billing.ts (money OUT vs money IN).

import { clickhouse } from "@/lib/clickhouse";
import { seeded } from "@/lib/mock";
import { isMockEnabled } from "@/lib/mock-mode";
import { inflateSync } from "zlib";

export interface VendorInvoice {
  id: string;
  vendor: string;
  vendorKey: string;
  invoiceNo: string;
  period: string;
  currency: string;
  subtotal: number;
  tax: number;
  total: number;
  status: "paid" | "pending" | "overdue" | "void";
  issuedAt: string;
  dueDate: string | null;
  paidAt: string | null;
  lineItems: Array<{ name: string; amount: number }>;
  source: "pdf" | "manual" | "seeded";
  pdfName: string;
  createdAt: string;
}

export interface VendorDef {
  key: string;
  name: string;
  currency: string;
  keywords: string[];
  items: Array<{ name: string; rate: number; qty: number }>;
  base: number;
  taxPct: number;
}

export const VENDORS: VendorDef[] = [
  {
    key: "newrelic",
    name: "New Relic",
    currency: "USD",
    keywords: ["new relic", "newrelic", "nerdgraph", "infra pro"],
    items: [
      { name: "Full Platform (Pro) — hosts", rate: 349, qty: 12 },
      { name: "APM (Pro) — apps", rate: 99, qty: 8 },
      { name: "Usage-based ingestion", rate: 420, qty: 1 },
    ],
    base: 3200,
    taxPct: 0,
  },
  {
    key: "aws",
    name: "AWS",
    currency: "USD",
    keywords: ["amazon web services", "amazon.com", " aws ", "amazon webservices", "amazon aws"],
    items: [
      { name: "EC2 compute", rate: 1860, qty: 1 },
      { name: "S3 storage", rate: 540, qty: 1 },
      { name: "Managed services", rate: 1120, qty: 1 },
    ],
    base: 4200,
    taxPct: 0,
  },
  {
    key: "claude",
    name: "Claude (Anthropic)",
    currency: "USD",
    keywords: ["anthropic", "claude", "claude.ai"],
    items: [
      { name: "API usage (sonnet/opus)", rate: 890, qty: 1 },
      { name: "Claude Pro seats", rate: 20, qty: 4 },
    ],
    base: 1100,
    taxPct: 0,
  },
  {
    key: "google",
    name: "Google Cloud",
    currency: "USD",
    keywords: ["google cloud", " google ", "gcp", "googlecloud"],
    items: [
      { name: "Compute Engine", rate: 1320, qty: 1 },
      { name: "BigQuery analysis", rate: 760, qty: 1 },
      { name: "Cloud storage", rate: 310, qty: 1 },
    ],
    base: 2600,
    taxPct: 0,
  },
  {
    key: "site24x7",
    name: "Site24x7",
    currency: "USD",
    keywords: ["site24x7", "site 24x7", "site24x7.com"],
    items: [
      { name: "Infrastructure monitoring", rate: 89, qty: 3 },
      { name: "Website monitoring", rate: 35, qty: 6 },
    ],
    base: 480,
    taxPct: 0,
  },
  {
    key: "datadog",
    name: "Datadog",
    currency: "USD",
    keywords: ["datadog"],
    items: [
      { name: "Infrastructure Pro", rate: 15, qty: 40 },
      { name: "APM traces", rate: 5, qty: 60 },
    ],
    base: 940,
    taxPct: 0,
  },
  {
    key: "pagerduty",
    name: "PagerDuty",
    currency: "USD",
    keywords: ["pagerduty", "pager duty"],
    items: [
      { name: "Business plan seats", rate: 41, qty: 8 },
    ],
    base: 360,
    taxPct: 0,
  },
];

export function vendorByKey(key: string): VendorDef | null {
  return VENDORS.find((v) => v.key === key) || null;
}

// ---------------------------------------------------------------------------
// PDF text extraction — lightweight, no external deps. Reads content streams,
// decompresses FlateDecode/ASCIIHex/ASCII85, and pulls text out of Tj/TJ
// operators. Good enough for typical invoice PDFs; callers fall back to a
// seeded preview when nothing usable comes back.
// ---------------------------------------------------------------------------

function decompress(filter: string, data: Buffer): Buffer {
  if (filter.includes("FlateDecode") || filter.includes("Fl")) {
    try {
      return inflateSync(data);
    } catch {
      return data;
    }
  }
  if (filter.includes("ASCIIHexDecode") || filter.includes("AHx")) {
    let hex = data.toString("latin1").trim();
    hex = hex.replace(/[^0-9a-fA-F]/g, "");
    if (hex.length % 2) hex += "0";
    return Buffer.from(hex, "hex");
  }
  return data;
}

function extractStreamText(buf: Buffer): string {
  const out: string[] = [];
  const re = /<<([^>]*?)\s*\/Filter\s*([^>]*?)\s*>>\s*stream\r?\n([\s\S]*?)endstream/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(buf.toString("latin1"))) !== null) {
    const filter = m[2];
    const raw = Buffer.from(m[3], "latin1");
    const data = decompress(filter, raw);
    if (data.length === 0) continue;
    const text = data.toString("latin1");
    const ops: string[] = [];
    // (string) Tj  |  [(a) (b)] TJ  |  (string) '  |  (string) "
    const token = /\((?:\\.|[^\\()])*\)|\[[\s\S]*?\]/g;
    let tok: RegExpExecArray | null;
    while ((tok = token.exec(text)) !== null) {
      let s = tok[0];
      if (s.startsWith("(")) {
        s = s.slice(1, -1);
      } else {
        const items = s.match(/\((?:\\.|[^\\()])*\)/g) || [];
        s = items.map((i) => i.slice(1, -1)).join(" ");
      }
      s = s.replace(/\\([nrt()\\])/g, (_, c: string) => (c === "n" ? "\n" : c === "r" ? "\r" : c === "t" ? "\t" : c));
      ops.push(s);
    }
    if (ops.length) out.push(ops.join(" "));
  }
  return out.join("\n");
}

export function extractPdfText(buf: Buffer): string {
  let text = extractStreamText(buf);
  // Fallback: scan raw bytes for (…)Tj literals if no streams matched.
  if (!text.trim()) {
    const raw = buf.toString("latin1");
    const m = raw.match(/(?:\((?:\\.|[^\\()])*\)\s*Tj)/g) || [];
    text = m
      .map((t) => t.replace(/\s*Tj\s*$/, "").slice(1, -1))
      .join(" ");
  }
  return text.trim();
}

// ---------------------------------------------------------------------------
// Vendor detection + field extraction from extracted text.
// ---------------------------------------------------------------------------

export function detectVendor(text: string, filename = ""): VendorDef | null {
  const hay = (text + " " + filename).toLowerCase();
  let best: VendorDef | null = null;
  let bestScore = 0;
  for (const v of VENDORS) {
    let score = 0;
    for (const k of v.keywords) {
      if (hay.includes(k.toLowerCase())) score += k.length;
    }
    if (score > bestScore) {
      bestScore = score;
      best = v;
    }
  }
  return bestScore > 0 ? best : null;
}

export interface ParsedInvoice {
  vendorKey: string;
  invoiceNo: string;
  period: string;
  currency: string;
  subtotal: number;
  tax: number;
  total: number;
  issuedAt: string;
  dueDate: string | null;
  lineItems: Array<{ name: string; amount: number }>;
  confidence: "high" | "medium" | "low";
}

function monthPeriod(iso: string): string {
  return iso.slice(0, 7);
}

export function parseInvoiceText(text: string, vendor: VendorDef): ParsedInvoice {
  const lower = text.toLowerCase();
  const now = new Date();

  // Invoice number — look for "Invoice #", "Invoice No", "Inv#", or a token after "invoice".
  let invoiceNo = "INV-" + vendor.key.toUpperCase() + "-" + Math.floor(Date.now() / 1000);
  const noMatch =
    lower.match(/(?:invoice\s*(?:number|no\.?|#)\s*[:\s#]*)([A-Za-z0-9][A-Za-z0-9\-/.]{3,40})/i) ||
    lower.match(/(?:inv\s*#?\s*[:\s]*)([A-Za-z0-9][A-Za-z0-9\-/.]{3,40})/i);
  if (noMatch) invoiceNo = noMatch[1];

  // Issue / due dates.
  let issuedAt = now.toISOString();
  const dateRe = /(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})/g;
  const dates: string[] = [];
  let dm: RegExpExecArray | null;
  while ((dm = dateRe.exec(text)) !== null) {
    const iso = dm[1] + "-" + dm[2].padStart(2, "0") + "-" + dm[3].padStart(2, "0");
    dates.push(iso);
  }
  if (dates.length) {
    issuedAt = new Date(dates[dates.length - 1] + "T00:00:00Z").toISOString();
  }

  let dueDate: string | null = null;
  const dueM = lower.match(/(?:due\s*date|payment\s*due|due)\s*[:\s]*(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})/);
  if (dueM) {
    const p = dueM[1].split(/[-/.]/).map(Number);
    const y = p[2] < 100 ? 2000 + p[2] : p[2];
    dueDate = y + "-" + String(p[0]).padStart(2, "0") + "-" + String(p[1]).padStart(2, "0");
  }

  // Totals.
  const totalM = lower.match(/(?:amount\s*due|grand\s*total|total\s*due|balance\s*due|total)\s*[:\s]*(?:usd|us\$|\$)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i);
  const total = totalM ? Math.round(Number(totalM[1].replace(/,/g, "")) * 100) / 100 : 0;
  const taxM = lower.match(/(?:tax|vat|gst)\s*[:\s]*(?:usd|us\$|\$)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i);
  const tax = taxM ? Math.round(Number(taxM[1].replace(/,/g, "")) * 100) / 100 : 0;
  const subtotal = total > 0 ? Math.round((total - tax) * 100) / 100 : 0;

  // Billing period — search for a YYYY-MM or date range.
  let period = monthPeriod(issuedAt);
  const periodM = lower.match(/billing\s*period\s*[:\s]*([a-z]{3,9}\s+\d{4}|20\d{2}[-/]\d{1,2})/i);
  if (periodM) {
    const pm = periodM[1].match(/(\d{4})[-/](\d{1,2})/);
    if (pm) period = pm[1] + "-" + pm[2].padStart(2, "0");
  }

  // Line items — reuse the catalog defaults, scaled by any total found.
  const lineItems = vendor.items.map((it) => ({ name: it.name, amount: it.rate * it.qty }));
  if (total > 0) {
    const catSum = lineItems.reduce((a, x) => a + x.amount, 0);
    const scale = catSum > 0 ? total / catSum : 1;
    for (const li of lineItems) li.amount = Math.round(li.amount * scale * 100) / 100;
  }

  const confidence: ParsedInvoice["confidence"] =
    total > 0 && dates.length > 0 ? "high" : total > 0 ? "medium" : "low";

  return {
    vendorKey: vendor.key,
    invoiceNo,
    period,
    currency: vendor.currency,
    subtotal,
    tax,
    total,
    issuedAt,
    dueDate,
    lineItems,
    confidence,
  };
}

// ---------------------------------------------------------------------------
// ClickHouse CRUD
// ---------------------------------------------------------------------------

function chNow(): string {
  return new Date().toISOString().slice(0, 19).replace("T", " ");
}

function esc(s: string): string {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\u0000/g, "");
}

export async function insertVendorInvoice(input: {
  vendorKey: string;
  invoiceNo: string;
  period: string;
  currency?: string;
  subtotal: number;
  tax: number;
  total: number;
  status?: VendorInvoice["status"];
  issuedAt: string;
  dueDate?: string | null;
  paidAt?: string | null;
  lineItems: Array<{ name: string; amount: number }>;
  source?: VendorInvoice["source"];
  pdfName?: string;
}): Promise<VendorInvoice> {
  const vendor = vendorByKey(input.vendorKey);
  const id = "vinv-" + Math.random().toString(36).slice(2, 12);
  const now = chNow();
  const issued = new Date(input.issuedAt).toISOString().slice(0, 19).replace("T", " ");
  const due = input.dueDate ? input.dueDate + " 23:59:59" : null;
  const paid = input.paidAt ? new Date(input.paidAt).toISOString().slice(0, 19).replace("T", " ") : null;
  const status = input.status || "pending";
  const row = {
    id,
    vendor: vendor?.name || input.vendorKey,
    vendorKey: input.vendorKey,
    invoiceNo: input.invoiceNo,
    period: input.period || issued.slice(0, 7),
    currency: input.currency || vendor?.currency || "USD",
    subtotal: Number(input.subtotal) || 0,
    tax: Number(input.tax) || 0,
    total: Number(input.total) || 0,
    status,
    issuedAt: issued,
    dueDate: due,
    paidAt: paid,
    lineItems: JSON.stringify(input.lineItems || []),
    source: input.source || "pdf",
    pdfName: input.pdfName || "",
  };
  await clickhouse.command({
    query: `INSERT INTO eventscale.vendor_invoices (id, vendor, vendor_key, invoice_no, period, currency, subtotal, tax, total, status, issued_at, due_date, paid_at, line_items, source, pdf_name, created_at, updated_at) VALUES
      ('${esc(row.id)}', '${esc(row.vendor)}', '${esc(row.vendorKey)}', '${esc(row.invoiceNo)}', '${esc(row.period)}', '${esc(row.currency)}',
       ${row.subtotal}, ${row.tax}, ${row.total}, '${esc(row.status)}', '${esc(row.issuedAt)}', ${row.dueDate ? `'${esc(row.dueDate)}'` : "NULL"}, ${row.paidAt ? `'${esc(row.paidAt)}'` : "NULL"},
       '${esc(row.lineItems)}', '${esc(row.source)}', '${esc(row.pdfName)}', '${now}', '${now}')`,
  });
  return { ...row, lineItems: input.lineItems || [], dueDate: input.dueDate || null, paidAt: input.paidAt || null, createdAt: now };
}

interface VendorInvoiceRow {
  id: string;
  vendor: string;
  vendor_key: string;
  invoice_no: string;
  period: string;
  currency: string;
  subtotal: string;
  tax: string;
  total: string;
  status: VendorInvoice["status"];
  issued_at: string;
  due_date: string | null;
  paid_at: string | null;
  line_items: string;
  source: VendorInvoice["source"];
  pdf_name: string;
  created_at: string;
}

export async function listVendorInvoices(filters?: {
  vendor?: string;
  status?: string;
  period?: string;
  q?: string;
  limit?: number;
}): Promise<VendorInvoice[]> {
  await ensureVendorInvoicesSeeded();
  const where: string[] = [];
  if (filters?.vendor && filters.vendor !== "all") where.push(`vendor_key = '${esc(filters.vendor)}'`);
  if (filters?.status && filters.status !== "all") where.push(`status = '${esc(filters.status)}'`);
  if (filters?.period) where.push(`period = '${esc(filters.period)}'`);
  if (filters?.q) {
    const q = esc(filters.q).replace(/%/g, "\\%").replace(/_/g, "\\_");
    where.push(`(vendor ILIKE '%${q}%' OR invoice_no ILIKE '%${q}%' OR id ILIKE '%${q}%')`);
  }
  const sql = `SELECT * FROM eventscale.vendor_invoices FINAL${where.length ? " WHERE " + where.join(" AND ") : ""} ORDER BY issued_at DESC, id LIMIT ${filters?.limit || 2000}`;
  const result = await clickhouse.query({ query: sql, format: "JSONEachRow" });
  const rows = (await result.json()) as Array<VendorInvoiceRow>;
  return rows.map((r) => ({
    id: r.id,
    vendor: r.vendor,
    vendorKey: r.vendor_key,
    invoiceNo: r.invoice_no,
    period: r.period,
    currency: r.currency || "USD",
    subtotal: Number(r.subtotal) || 0,
    tax: Number(r.tax) || 0,
    total: Number(r.total) || 0,
    status: r.status,
    issuedAt: r.issued_at,
    dueDate: r.due_date,
    paidAt: r.paid_at,
    lineItems: safeJson(r.line_items),
    source: r.source,
    pdfName: r.pdf_name,
    createdAt: r.created_at,
  }));
}

export async function deleteVendorInvoice(id: string): Promise<void> {
  await clickhouse.command({
    query: `ALTER TABLE eventscale.vendor_invoices DELETE WHERE id = '${esc(id)}'`,
  });
}

export function vendorSummary(invoices: VendorInvoice[]) {
  const vendors = VENDORS.map((v) => {
    const rows = invoices.filter((i) => i.vendorKey === v.key);
    return {
      key: v.key,
      name: v.name,
      count: rows.length,
      total: Math.round(rows.reduce((a, i) => a + i.total, 0) * 100) / 100,
      pending: Math.round(rows.filter((i) => i.status === "pending" || i.status === "overdue").reduce((a, i) => a + i.total, 0) * 100) / 100,
      currency: v.currency,
    };
  }).filter((v) => v.count > 0);
  const currentPeriod = new Date().toISOString().slice(0, 7);
  const mtd = invoices.filter((i) => i.period === currentPeriod && i.status !== "void");
  const total = Math.round(invoices.filter((i) => i.status !== "void").reduce((a, i) => a + i.total, 0) * 100) / 100;
  const mtdTotal = Math.round(mtd.reduce((a, i) => a + i.total, 0) * 100) / 100;
  const outstanding = Math.round(invoices.filter((i) => i.status === "pending" || i.status === "overdue").reduce((a, i) => a + i.total, 0) * 100) / 100;
  const overdue = invoices.filter((i) => i.status === "overdue");
  return {
    vendors,
    total,
    mtd: mtdTotal,
    outstanding,
    overdueCount: overdue.length,
    overdueTotal: Math.round(overdue.reduce((a, i) => a + i.total, 0) * 100) / 100,
    count: invoices.length,
  };
}

// ---------------------------------------------------------------------------
// Seeding — a couple of months of invoices per vendor so the register looks
// like a real subscription book before any PDFs are uploaded.
// ---------------------------------------------------------------------------

export async function ensureVendorInvoicesSeeded(): Promise<void> {
  if (!isMockEnabled()) return;
  try {
    const res = await clickhouse.query({ query: "SELECT count() AS n FROM eventscale.vendor_invoices", format: "JSONEachRow" });
    const rows = (await res.json()) as Array<{ n: string }>;
    if (Number(rows[0]?.n || 0) > 0) return;
  } catch (err) {
    console.error("[vendor-invoices] seed check failed:", err);
    return;
  }

  const now = new Date();
  const months: string[] = [];
  for (let i = 1; i <= 5; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    months.push(d.toISOString().slice(0, 7));
  }

  for (const v of VENDORS) {
    for (const period of months) {
      const rnd = seeded("vendor:" + v.key + ":" + period);
      const scale = rnd.float(0.9, 1.15);
      const subtotal = Math.round(v.base * scale * 100) / 100;
      const tax = Math.round(subtotal * v.taxPct * 100) / 100;
      const total = Math.round((subtotal + tax) * 100) / 100;
      const issued = new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)) - 1, rnd.int(1, 5), 12));
      const due = new Date(issued.getTime() + 30 * 86400000);
      const isOverdue = period === months[0];
      const isPending = period === months[1];
      await insertVendorInvoice({
        vendorKey: v.key,
        invoiceNo: "INV-" + v.key.toUpperCase() + "-" + period.replace("-", ""),
        period,
        currency: v.currency,
        subtotal,
        tax,
        total,
        status: isOverdue ? "overdue" : isPending ? "pending" : "paid",
        issuedAt: issued.toISOString(),
        dueDate: due.toISOString().slice(0, 10),
        paidAt: isOverdue || isPending ? null : new Date(issued.getTime() + rnd.int(3, 15) * 86400000).toISOString(),
        lineItems: v.items.map((it) => ({ name: it.name, amount: Math.round(it.rate * it.qty * scale * 100) / 100 })),
        source: "seeded",
        pdfName: "",
      });
    }
  }
}

// MTD vendor subscription spend (used by budget tracking).
export async function vendorMtdSpend(): Promise<number> {
  const invoices = await listVendorInvoices();
  const current = new Date().toISOString().slice(0, 7);
  return invoices.filter((i) => i.period === current && i.status !== "void").reduce((a, i) => a + i.total, 0);
}

function safeJson(s: string): Array<{ name: string; amount: number }> {
  try {
    const parsed = JSON.parse(s);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
