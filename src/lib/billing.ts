import { clickhouse } from "@/lib/clickhouse";
import { seeded } from "@/lib/mock";
import { isMockEnabled } from "@/lib/mock-mode";
import { listCustomerStats } from "@/lib/customers";

export interface Plan {
  base: number;
  includedCalls: number;
  overagePer1k: number;
}

export const PLANS: Record<string, Plan> = {
  Enterprise: { base: 45000, includedCalls: 50_000_000, overagePer1k: 0.85 },
  Business: { base: 22000, includedCalls: 25_000_000, overagePer1k: 1.0 },
  Pro: { base: 9000, includedCalls: 10_000_000, overagePer1k: 1.3 },
};

export const TAX_RATES: Record<string, number> = {
  "us-east-1": 0.08,
  "us-west-2": 0.08,
  "eu-west-1": 0.2,
  "eu-central-1": 0.2,
  "ap-south-1": 0.18,
};

interface ContractMeta {
  region: string;
  plan: string;
  start: string;
  termMonths: number;
  autoPay: boolean;
  paymentMethod: string;
  firstIdx: number;
  lastIdx: number;
}

const CONTRACT_META: Record<string, ContractMeta> = {
  "Dazn": { region: "eu-central-1", plan: "Enterprise", start: "2025-09-12", termMonths: 12, autoPay: true, paymentMethod: "Visa •••4242", firstIdx: 0, lastIdx: 5 },
  "Astro": { region: "ap-southeast-1", plan: "Enterprise", start: "2026-01-10", termMonths: 12, autoPay: false, paymentMethod: "ACH •••8103", firstIdx: 0, lastIdx: 5 },
  "Sony": { region: "ap-south-1", plan: "Enterprise", start: "2026-07-05", termMonths: 12, autoPay: true, paymentMethod: "Visa •••9912", firstIdx: 0, lastIdx: 1 },
  "GLOBAL IE": { region: "eu-west-1", plan: "Business", start: "2025-08-18", termMonths: 12, autoPay: true, paymentMethod: "Mastercard •••5540", firstIdx: 0, lastIdx: 5 },
  "GLOBAL NV": { region: "us-east-1", plan: "Business", start: "2026-05-20", termMonths: 36, autoPay: false, paymentMethod: "Wire transfer", firstIdx: 0, lastIdx: 3 },
  "DTV": { region: "us-east-1", plan: "Business", start: "2025-03-01", termMonths: 12, autoPay: true, paymentMethod: "Visa •••3310", firstIdx: 1, lastIdx: 5 },
};

export const INVOICE_MONTHS = 6;

export interface Invoice {
  id: string;
  customer: string;
  period: string;
  status: "draft" | "issued" | "paid" | "overdue" | "void";
  planFee: number;
  usageFee: number;
  tax: number;
  total: number;
  currency: string;
  taxRate: number;
  usageCalls: number;
  overageCalls: number;
  includedCalls: number;
  dueDate: string;
  issuedAt: string;
  paidAt: string | null;
  lineItems: Array<{ name: string; amount: number }>;
}

interface InvoiceRow {
  id: string;
  customer_name: string;
  period: string;
  status: Invoice["status"];
  plan_fee: string | number;
  usage_fee: string | number;
  tax: string | number;
  total: string | number;
  currency: string;
  tax_rate: string | number;
  usage_calls: string | number;
  overage_calls: string | number;
  included_calls: string | number;
  due_date: string;
  issued_at: string;
  paid_at: string | null;
  line_items: string;
}

export interface Contract {
  name: string;
  plan: string;
  region: string;
  baseFee: number;
  usageFee: number;
  mrr: number;
  termMonths: number;
  start: string;
  renewal: string;
  daysToRenewal: number;
  status: "renewing" | "upcoming" | "active";
  commitment: number;
  commitmentProgress: number;
  autoPay: boolean;
  paymentMethod: string;
  currency: string;
}

export function billingPeriods(count = INVOICE_MONTHS): string[] {
  const now = new Date();
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    out.push(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
  }
  return out;
}

export const DEFAULT_CONFIG: Record<string, string> = {
  default_currency: "USD",
  payment_terms_days: "30",
  tax_inclusive: "false",
  late_fee_pct: "1.5",
  dunning_enabled: "true",
  dunning_reminders: "[7,15,25]",
  invoice_prefix: "ESC-",
  // Anomaly-driven revenue chargeback: detected events become billable line
  // items on the customer's invoice. chargeback_rate = % of the measured
  // incremental event cost that is passed through to the customer.
  chargeback_enabled: "true",
  chargeback_rate: "1.0",
};

export async function getBillingConfig(): Promise<Record<string, string>> {
  const config = { ...DEFAULT_CONFIG };
  try {
    const result = await clickhouse.query({ query: "SELECT key, value FROM eventscale.billing_config", format: "JSONEachRow" });
    const rows = (await result.json()) as Array<{ key: string; value: string }>;
    for (const r of rows) config[r.key] = r.value;
  } catch (err) {
    console.error("[billing] config read failed:", err);
  }
  return config;
}

export async function setBillingConfig(patch: Record<string, string>): Promise<Record<string, string>> {
  const config = { ...(await getBillingConfig()), ...patch };
  for (const [key, value] of Object.entries(patch)) {
    await clickhouse.command({ query: `ALTER TABLE eventscale.billing_config DELETE WHERE key = '${esc(key)}'` }).catch(() => {});
    await clickhouse.command({ query: `INSERT INTO eventscale.billing_config (key, value) VALUES ('${esc(key)}', '${esc(String(value))}')` });
  }
  return config;
}

function isActive(meta: ContractMeta, idx: number): boolean {
  if (idx < meta.firstIdx) return false;
  if (idx > meta.lastIdx) return false;
  return true;
}

// Invoice line-item formatting. Both exist as module-private helpers in
// metering.ts / anomaly.ts; billing.ts referenced them without having them,
// which threw at runtime as soon as an invoice was generated.
function fmtM(n: number): string {
  return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "x";
}

function chNow(): string {
  return new Date().toISOString().slice(0, 19).replace("T", " ");
}

function toChDate(d: Date): string {
  return d.toISOString().slice(0, 19).replace("T", " ");
}

function baseCalls(name: string, realByCust: Map<string, number>): number {
  if (name === "Hooli") return seeded("Hooli:calls").int(36000000, 44000000);
  return realByCust.get(name) ?? seeded(name + ":calls30d").int(15000000, 50000000);
}

export async function ensureInvoicesSeeded(): Promise<void> {
  if (!isMockEnabled()) return;
  try {
    const res = await clickhouse.query({ query: "SELECT count() AS n FROM eventscale.invoices", format: "JSONEachRow" });
    const rows = (await res.json()) as Array<{ n: string }>;
    if (Number(rows[0]?.n || 0) > 0) return;
  } catch {
    return;
  }

  const stats = await listCustomerStats();
  const realByCust = new Map(stats.map((s) => [s.name, s.calls30d]));
  const config = await getBillingConfig();
  const terms = Number(config.payment_terms_days || 30);
  const periods = billingPeriods();
  const today = new Date();

  for (const [customer, meta] of Object.entries(CONTRACT_META)) {
    for (let idx = 0; idx < periods.length; idx++) {
      if (!isActive(meta, idx)) continue;
      const period = periods[idx];
      const plan = PLANS[meta.plan];
      const periodStart = new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)) - 1, 1));
      const usageCalls = Math.round(baseCalls(customer, realByCust) * seeded(customer + ":" + period).float(0.8, 1.18));
      const overageCalls = Math.max(0, usageCalls - plan.includedCalls);
      const planFee = plan.base;
      const usageFee = round2((overageCalls / 1000) * plan.overagePer1k);
      const taxRate = TAX_RATES[meta.region] ?? 0;
      const tax = round2((planFee + usageFee) * taxRate);
      const total = round2(planFee + usageFee + tax);

      let issuedAt = new Date(periodStart.getTime() + 2 * 86400000);
      if (issuedAt > today) issuedAt = today;
      const dueDate = new Date(issuedAt.getTime() + terms * 86400000);

      let status: Invoice["status"];
      let paidAt: string | null = null;
      if (idx === 0) status = "issued";
      else if (idx === 1 && customer === "Astro") status = "overdue";
      else {
        status = "paid";
        paidAt = toChDate(new Date(issuedAt.getTime() + seeded(customer + ":pay:" + period).int(1, 8) * 86400000));
      }

      const lineItems = [
        { name: `Plan fee — ${meta.plan}`, amount: planFee },
        overageCalls > 0
          ? { name: `Usage overage — ${fmtM(overageCalls)} calls @ $${plan.overagePer1k.toFixed(2)}/1k`, amount: usageFee }
          : { name: `Usage overage — within ${fmtM(plan.includedCalls)} included`, amount: 0 },
        { name: `Tax — ${Math.round(taxRate * 100)}%`, amount: tax },
      ];

      await insertInvoice({
        id: `inv-${slug(customer)}-${period}`,
        customer,
        period,
        status,
        planFee,
        usageFee,
        tax,
        total,
        currency: config.default_currency || "USD",
        taxRate,
        usageCalls,
        overageCalls,
        includedCalls: plan.includedCalls,
        dueDate: toChDate(dueDate),
        issuedAt: toChDate(issuedAt),
        paidAt,
        lineItems,
      });
    }
  }
}

async function insertInvoice(inv: {
  id: string;
  customer: string;
  period: string;
  status: Invoice["status"];
  planFee: number;
  usageFee: number;
  tax: number;
  total: number;
  currency: string;
  taxRate: number;
  usageCalls: number;
  overageCalls: number;
  includedCalls: number;
  dueDate: string;
  issuedAt: string;
  paidAt: string | null;
  lineItems: Array<{ name: string; amount: number }>;
}): Promise<void> {
  await clickhouse.command({
    query: `INSERT INTO eventscale.invoices (id, customer_name, period, status, plan_fee, usage_fee, tax, total, currency, tax_rate, usage_calls, overage_calls, included_calls, due_date, issued_at, paid_at, line_items, updated_at) VALUES
      ('${esc(inv.id)}', '${esc(inv.customer)}', '${esc(inv.period)}', '${esc(inv.status)}', ${inv.planFee}, ${inv.usageFee}, ${inv.tax}, ${inv.total}, '${esc(inv.currency)}', ${inv.taxRate}, ${inv.usageCalls}, ${inv.overageCalls}, ${inv.includedCalls}, '${inv.dueDate}', '${inv.issuedAt}', ${inv.paidAt ? `'${inv.paidAt}'` : "NULL"}, '${esc(JSON.stringify(inv.lineItems))}', '${chNow()}')`,
  });
}

export async function listInvoices(filters?: {
  status?: string;
  customer?: string;
  q?: string;
  limit?: number;
}): Promise<Invoice[]> {
  await ensureInvoicesSeeded();
  const where: string[] = [];
  if (filters?.status && filters.status !== "all") where.push(`status = '${esc(filters.status)}'`);
  if (filters?.customer) where.push(`customer_name = '${esc(filters.customer)}'`);
  if (filters?.q) {
    const q = esc(filters.q).replace(/%/g, "\\%").replace(/_/g, "\\_");
    where.push(`(customer_name ILIKE '%${q}%' OR id ILIKE '%${q}%')`);
  }
  const sql = `SELECT * FROM eventscale.invoices FINAL${where.length ? " WHERE " + where.join(" AND ") : ""} ORDER BY period DESC, customer_name LIMIT ${filters?.limit || 2000}`;
  const result = await clickhouse.query({ query: sql, format: "JSONEachRow" });
  const rows = (await result.json()) as Array<InvoiceRow>;
  return rows.map((r) => ({
    id: r.id,
    customer: r.customer_name,
    period: r.period,
    status: r.status,
    planFee: Number(r.plan_fee) || 0,
    usageFee: Number(r.usage_fee) || 0,
    tax: Number(r.tax) || 0,
    total: Number(r.total) || 0,
    currency: r.currency || "USD",
    taxRate: Number(r.tax_rate) || 0,
    usageCalls: Number(r.usage_calls) || 0,
    overageCalls: Number(r.overage_calls) || 0,
    includedCalls: Number(r.included_calls) || 0,
    dueDate: r.due_date,
    issuedAt: r.issued_at,
    paidAt: r.paid_at,
    lineItems: safeJson(r.line_items),
  }));
}

export async function updateInvoiceStatus(id: string, status: string, paidAt?: string): Promise<Invoice> {
  const all = await listInvoices({ limit: 100000 });
  const inv = all.find((i) => i.id === id);
  if (!inv) throw new Error("Invoice not found");
  const next = { ...inv, status: status as Invoice["status"], paidAt: status === "paid" ? paidAt || chNow() : inv.paidAt };
  await insertInvoice({
    id: next.id,
    customer: next.customer,
    period: next.period,
    status: next.status,
    planFee: next.planFee,
    usageFee: next.usageFee,
    tax: next.tax,
    total: next.total,
    currency: next.currency,
    taxRate: next.taxRate,
    usageCalls: next.usageCalls,
    overageCalls: next.overageCalls,
    includedCalls: next.includedCalls,
    dueDate: next.dueDate,
    issuedAt: next.issuedAt,
    paidAt: next.paidAt,
    lineItems: next.lineItems,
  });
  return next;
}

export interface BillingOverview {
  summary: {
    mrr: number;
    arr: number;
    mrrDeltaPct: number;
    nrr: number;
    grr: number;
    churnRate: number;
    billedMonth: number;
    paidMonth: number;
    outstanding: number;
    overdue: number;
    overdueCount: number;
    activeCustomers: number;
    newMRR: number;
    expansionMRR: number;
    contractionMRR: number;
    churnedMRR: number;
  };
  trend: Array<{ period: string; base: number; usage: number; total: number; billed: number; customers: number }>;
  movement: Array<{ key: string; label: string; value: number; positive: boolean }>;
  perCustomer: Array<{
    name: string;
    plan: string;
    region: string;
    baseFee: number;
    usageFee: number;
    mrr: number;
    calls: number;
    overageCalls: number;
    costMonth: number;
    grossMargin: number;
    marginPct: number;
    renewal: string;
    daysToRenewal: number;
    status: string;
    paymentMethod: string;
    autoPay: boolean;
    commitment: number;
    commitmentProgress: number;
  }>;
}

export async function getBillingOverview(): Promise<BillingOverview> {
  const invoices = await listInvoices({ limit: 100000 });
  const active = invoices.filter((i) => i.status !== "void");
  const periods = billingPeriods();
  const curP = periods[0];
  const lastP = periods[1];

  const byPeriod: Record<string, Invoice[]> = {};
  for (const i of active) (byPeriod[i.period] ||= []).push(i);
  const cur = byPeriod[curP] || [];
  const last = byPeriod[lastP] || [];

  const sumFees = (list: Invoice[]) => list.reduce((a, i) => a + i.planFee + i.usageFee, 0);
  const sumTotal = (list: Invoice[]) => list.reduce((a, i) => a + i.total, 0);
  const sumPlan = (list: Invoice[]) => list.reduce((a, i) => a + i.planFee, 0);

  const mrr = sumFees(cur);
  const mrrLast = sumFees(last);
  const curByCust = groupBy(cur, "customer");
  const lastByCust = groupBy(last, "customer");

  let commonCur = 0;
  let commonLast = 0;
  let commonCurBase = 0;
  let commonLastBase = 0;
  let expansion = 0;
  let contraction = 0;
  for (const [c, rows] of Object.entries(curByCust)) {
    const lrows = lastByCust[c];
    if (!lrows) continue;
    const curT = sumFees(rows);
    const lastT = sumFees(lrows);
    commonCur += curT;
    commonLast += lastT;
    commonCurBase += sumPlan(rows);
    commonLastBase += sumPlan(lrows);
    if (curT >= lastT) expansion += curT - lastT;
    else contraction += lastT - curT;
  }
  let newMRR = 0;
  for (const [c, rows] of Object.entries(curByCust)) {
    if (!lastByCust[c]) newMRR += sumFees(rows);
  }
  const churnedMRR = mrrLast - commonLast;
  const nrr = commonLast ? (commonCur / commonLast) * 100 : 0;
  const grr = commonLastBase ? (commonCurBase / commonLastBase) * 100 : 0;
  const churnRate = mrrLast ? (churnedMRR / mrrLast) * 100 : 0;
  const mrrDeltaPct = mrrLast ? ((mrr - mrrLast) / mrrLast) * 100 : 0;

  const billedMonth = sumTotal(cur);
  const paidMonth = invoices.filter((i) => i.period === curP && i.status === "paid").reduce((a, i) => a + i.total, 0);
  const outstanding = invoices.filter((i) => i.status === "issued" || i.status === "overdue").reduce((a, i) => a + i.total, 0);
  const overdue = invoices.filter((i) => i.status === "overdue").reduce((a, i) => a + i.total, 0);
  const overdueCount = invoices.filter((i) => i.status === "overdue").length;

  const trend = periods
    .slice(0)
    .reverse()
    .map((p) => {
      const rows = byPeriod[p] || [];
      return {
        period: p,
        base: round2(sumPlan(rows)),
        usage: round2(rows.reduce((a, i) => a + i.usageFee, 0)),
        total: round2(sumFees(rows)),
        billed: round2(sumTotal(rows)),
        customers: rows.length,
      };
    });

  const movement = [
    { key: "new", label: "New logos", value: newMRR, positive: true },
    { key: "expansion", label: "Expansion", value: expansion, positive: true },
    { key: "contraction", label: "Contraction", value: contraction, positive: false },
    { key: "churn", label: "Churn", value: churnedMRR, positive: false },
  ];

  const stats = await listCustomerStats();
  const costBy = new Map(stats.map((s) => [s.name, s.costMonth]));
  const perCustomer = Object.entries(curByCust)
    .map(([name, rows]) => {
      const meta = CONTRACT_META[name];
      const baseFee = sumPlan(rows);
      const usageFee = round2(rows.reduce((a, i) => a + i.usageFee, 0));
      const mrrRow = baseFee + usageFee;
      const costMonth = costBy.get(name) || 0;
      const grossMargin = mrrRow - costMonth;
      const marginPct = mrrRow ? (grossMargin / mrrRow) * 100 : 0;
      const calls = rows.reduce((a, i) => a + i.usageCalls, 0);
      const commitment = (meta ? PLANS[meta.plan].base : 0) * 12;
      const spent = invoices.filter((i) => i.customer === name && i.status !== "void").reduce((a, i) => a + i.planFee + i.usageFee, 0);
      const renewal = meta ? addMonths(meta.start, meta.termMonths) : "";
      const days = renewal ? daysUntil(renewal) : 0;
      return {
        name,
        plan: meta?.plan || "Business",
        region: meta?.region || "us-east-1",
        baseFee,
        usageFee,
        mrr: round2(mrrRow),
        calls,
        overageCalls: rows.reduce((a, i) => a + i.overageCalls, 0),
        costMonth,
        grossMargin: round2(grossMargin),
        marginPct: round2(marginPct),
        renewal,
        daysToRenewal: days,
        status: days <= 30 ? "renewing" : days <= 90 ? "upcoming" : "active",
        paymentMethod: meta?.paymentMethod || "—",
        autoPay: meta?.autoPay ?? true,
        commitment,
        commitmentProgress: Math.round((spent / Math.max(1, commitment)) * 100),
      };
    })
    .sort((a, b) => b.mrr - a.mrr);

  return {
    summary: {
      mrr: round2(mrr),
      arr: round2(mrr * 12),
      mrrDeltaPct: round2(mrrDeltaPct),
      nrr: round2(nrr),
      grr: round2(grr),
      churnRate: round2(churnRate),
      billedMonth: round2(billedMonth),
      paidMonth: round2(paidMonth),
      outstanding: round2(outstanding),
      overdue: round2(overdue),
      overdueCount,
      activeCustomers: perCustomer.length,
      newMRR: round2(newMRR),
      expansionMRR: round2(expansion),
      contractionMRR: round2(contraction),
      churnedMRR: round2(churnedMRR),
    },
    trend,
    movement,
    perCustomer,
  };
}

export async function listContracts(): Promise<{ contracts: Contract[]; summary: { active: number; mrr: number; annualCommitment: number; expiring: number } }> {
  const invoices = await listInvoices({ limit: 100000 });
  const active = invoices.filter((i) => i.status !== "void");
  const periods = billingPeriods();
  const curP = periods[0];
  const cur = active.filter((i) => i.period === curP);
  const curByCust = groupBy(cur, "customer");

  const contracts: Contract[] = Object.entries(CONTRACT_META)
    .filter(([name]) => name !== "Hooli")
    .map(([name, meta]) => {
      const rows = curByCust[name] || [];
      const baseFee = PLANS[meta.plan].base;
      const usageFee = round2(rows.reduce((a, i) => a + i.usageFee, 0));
      const mrr = baseFee + usageFee;
      const renewal = addMonths(meta.start, meta.termMonths);
      const days = daysUntil(renewal);
      const status: Contract["status"] = days <= 30 ? "renewing" : days <= 90 ? "upcoming" : "active";
      const commitment = baseFee * 12;
      const spent = active.filter((i) => i.customer === name).reduce((a, i) => a + i.planFee + i.usageFee, 0);
      return {
        name,
        plan: meta.plan,
        region: meta.region,
        baseFee,
        usageFee,
        mrr: round2(mrr),
        termMonths: meta.termMonths,
        start: meta.start,
        renewal,
        daysToRenewal: days,
        status,
        commitment,
        commitmentProgress: Math.round((spent / Math.max(1, commitment)) * 100),
        autoPay: meta.autoPay,
        paymentMethod: meta.paymentMethod,
        currency: "USD",
      };
    })
    .sort((a, b) => b.mrr - a.mrr);

  return {
    contracts,
    summary: {
      active: contracts.length,
      mrr: round2(contracts.reduce((a, c) => a + c.mrr, 0)),
      annualCommitment: round2(contracts.reduce((a, c) => a + c.commitment, 0)),
      expiring: contracts.filter((c) => c.daysToRenewal <= 60).length,
    },
  };
}

function addMonths(dateStr: string, months: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + months, d));
  return dt.toISOString().slice(0, 10);
}

function daysUntil(dateStr: string): number {
  const target = new Date(dateStr + "T00:00:00Z").getTime();
  return Math.max(0, Math.ceil((target - Date.now()) / 86400000));
}

function groupBy<T>(list: T[], key: string): Record<string, T[]> {
  const out: Record<string, T[]> = {};
  for (const item of list) {
    const k = String((item as Record<string, unknown>)[key]);
    (out[k] ||= []).push(item);
  }
  return out;
}

function safeJson(s: string): Array<{ name: string; amount: number }> {
  try {
    const parsed = JSON.parse(s);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function esc(s: string): string {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\u0000/g, "");
}
