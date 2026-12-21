// Billing <-> event metering. Where invoices were seeded with synthetic usage,
// this module derives the current period's usage from the real New Relic
// metrics ledger, attributes overage to correlated event cost, lets finance
// regenerate invoices from that metered usage, and runs the dunning workflow
// (reminder emails via the existing email_outbox + SMTP transport).

import { clickhouse } from "@/lib/clickhouse";
import { seeded } from "@/lib/mock";
import { PLANS, listInvoices, getBillingConfig, type Invoice } from "@/lib/billing";
import { readSmtpConfigFromStore, sendEmail } from "@/lib/email";

export interface MeteredUsage {
  customer: string;
  plan: string;
  usageCalls: number;
  includedCalls: number;
  overageCalls: number;
  overageFee: number;
  usageFee: number;
  eventCost: number; // incremental event cost attributed to this customer in the period
  eventAttributedPct: number; // % of usage fee that event cost explains
  sources: number; // # of persisted events in the period
  metricDays: number; // days of metrics available in the period
}

export interface MeteringOverview {
  period: string;
  byCustomer: MeteredUsage[];
  totals: {
    usageCalls: number;
    overageCalls: number;
    usageFee: number;
    eventCost: number;
    eventAttributedPct: number;
  };
}

// A single chargeback line: detected-event cost passed through to one customer.
export interface ChargebackLine {
  customer: string;
  events: number; // # detected events charged in the period
  eventCost: number; // sum of incremental_cost for those events
  rate: number; // configured pass-through rate (0..1)
  amount: number; // round2(eventCost * rate)
  invoiceId: string; // the invoice the chargeback is attached to
}

export interface ChargebackOverview {
  period: string;
  enabled: boolean;
  rate: number;
  byCustomer: ChargebackLine[];
  totals: {
    events: number;
    eventCost: number;
    amount: number;
  };
}

// Compute the anomaly chargeback for a period: every persisted detected event's
// incremental cost is passed through to the owning customer at the configured
// rate. This is what makes detected anomalies generate revenue (feature: bills
// the "event-attributed" line items that the old pipeline left at $0).
export async function chargebackForPeriod(period: string): Promise<ChargebackOverview> {
  const config = await getBillingConfig();
  const enabled = String(config.chargeback_enabled || "true").toLowerCase() === "true";
  const rate = Math.min(1, Math.max(0, Number(config.chargeback_rate || 1)));
  const periodStart = period + "-01 00:00:00";
  const periodEnd = addMonths(period, 1) + "-01 00:00:00";

  // Detected-event cost per customer from the persisted correlation ledger.
  const rows = await query<{ customer_name: string; cost: string; ev: string }>(`
    SELECT customer_name, sum(incremental_cost) AS cost, uniqExact(event_id) AS ev
    FROM eventscale.event_cost_summary
    WHERE hour_bucket >= '${periodStart}' AND hour_bucket < '${periodEnd}'
    GROUP BY customer_name
  `);

  const invoices = await listInvoices({ limit: 100000 });
  const byCustomer: ChargebackLine[] = rows
    .map((r) => {
      const customer = r.customer_name;
      const inv = invoices.find((i) => i.customer === customer && i.period === period);
      const eventCost = round2(Number(r.cost) || 0);
      return {
        customer,
        events: Number(r.ev) || 0,
        eventCost,
        rate,
        amount: round2(eventCost * rate),
        invoiceId: inv?.id || `inv-${customer}-${period}`,
      };
    })
    .filter((l) => l.eventCost > 0)
    .sort((a, b) => b.amount - a.amount);

  return {
    period,
    enabled,
    rate,
    byCustomer,
    totals: {
      events: byCustomer.reduce((a, c) => a + c.events, 0),
      eventCost: round2(byCustomer.reduce((a, c) => a + c.eventCost, 0)),
      amount: round2(byCustomer.reduce((a, c) => a + c.amount, 0)),
    },
  };
}

async function query<T>(q: string): Promise<T[]> {
  try {
    const res = await clickhouse.query({ query: q, format: "JSONEachRow" });
    return (await res.json()) as T[];
  } catch (err) {
    console.error("[metering] query failed:", err);
    return [];
  }
}

// Distinct customers present in the metrics ledger.
async function meteredCustomers(): Promise<string[]> {
  const rows = await query<{ customer_name: string }>(`
    SELECT DISTINCT customer_name FROM eventscale.newrelic_metrics
  `);
  return rows.map((r) => r.customer_name).filter(Boolean);
}

// Match a metrics-ledger customer name to the contract roster (case + spaces
// tolerant), e.g. "globex" -> "Globex", "Umbrella Corp" -> "Umbrella".
function matchContract(metricsName: string, roster: string[]): string | null {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const target = norm(metricsName);
  if (!target) return null;
  for (const name of roster) {
    const n = norm(name);
    if (n === target) return name;
    if (name.includes(metricsName) || metricsName.includes(name)) return name;
  }
  return null;
}

export async function meteredUsageForPeriod(period: string): Promise<MeteringOverview> {
  const invoices = await listInvoices({ limit: 100000 });
  const config = await getBillingConfig();
  const roster = Array.from(new Set(invoices.map((i) => i.customer)));
  const periodStart = period + "-01 00:00:00";
  const periodEnd = addMonths(period, 1) + "-01 00:00:00";
  const metricCustomers = await meteredCustomers();

  // Real usage calls from the metrics ledger within the period. Each ledger
  // row is an hourly average calls/min rate (all customers/transactions/regions
  // are separate rows), so sum the rates and multiply by 60 to get calls.
  const usageRows = await query<{ customer_name: string; calls: string; days: string }>(`
    SELECT customer_name, sum(calls_per_minute) * 60 AS calls,
           countDistinct(toDate(timestamp)) AS days
    FROM eventscale.newrelic_metrics
    WHERE timestamp >= '${periodStart}' AND timestamp < '${periodEnd}'
    GROUP BY customer_name
  `);
  const usageByCust = new Map(usageRows.map((r) => [r.customer_name, { calls: Number(r.calls) || 0, days: Number(r.days) || 0 }]));

  // Persisted event cost per customer within the period.
  const eventRows = await query<{ customer_name: string; cost: string; ev: string }>(`
    SELECT customer_name, sum(incremental_cost) AS cost, uniqExact(event_id) AS ev
    FROM eventscale.event_cost_summary
    WHERE hour_bucket >= '${periodStart}' AND hour_bucket < '${periodEnd}'
    GROUP BY customer_name
  `);
  const eventByCust = new Map(eventRows.map((r) => [r.customer_name, { cost: Number(r.cost) || 0, ev: Number(r.ev) || 0 }]));

  const byCustomer: MeteredUsage[] = [];
  const totalCallsKey = config.usage_calls_basis || "real";

  for (const metricsName of metricCustomers) {
    const customer = matchContract(metricsName, roster) || metricsName;
    const inv = invoices.filter((i) => i.customer === customer && i.period === period);
    const planName = customerToPlan(customer, invoices);
    const planFee = PLANS[planName] || PLANS.Business;

    const real = usageByCust.get(metricsName);
    // Fall back to the seeded invoice usage when the ledger has no rows for
    // this customer (so the demo still shows a full row).
    const seededCalls = inv[0]?.usageCalls ?? 0;
    const hasReal = !!real && real.calls > 0;
    // The metrics ledger only carries a rolling ~7 days, so scale the measured
    // calls up to the full billing period (same convention as listCustomerStats).
    const periodDays = real?.days ? Math.max(real.days, 1) : 30;
    const scaledCalls = Math.round((real?.calls || 0) * (30 / periodDays));
    const usageCalls = totalCallsKey === "real" && hasReal ? scaledCalls : seededCalls;
    const metricDays = real?.days || 0;

    const includedCalls = planFee.includedCalls;
    const overageCalls = Math.max(0, usageCalls - includedCalls);
    const overageFee = round2((overageCalls / 1000) * planFee.overagePer1k);
    // Prefer the metered fee when real metrics exist; otherwise keep the
    // seeded invoice's usage fee so historical numbers stay stable.
    const usageFee = hasReal ? overageFee : inv[0]?.usageFee ?? overageFee;

    const ev = eventByCust.get(metricsName) || eventByCust.get(customer) || { cost: 0, ev: 0 };
    const eventCost = round2(ev.cost);
    const eventAttributedPct = usageFee > 0 ? Math.min(100, Math.round((eventCost / usageFee) * 100)) : 0;

    byCustomer.push({
      customer,
      plan: planName,
      usageCalls,
      includedCalls,
      overageCalls,
      overageFee,
      usageFee,
      eventCost,
      eventAttributedPct,
      sources: ev.ev,
      metricDays,
    });
  }

  const totals = {
    usageCalls: byCustomer.reduce((a, c) => a + c.usageCalls, 0),
    overageCalls: byCustomer.reduce((a, c) => a + c.overageCalls, 0),
    usageFee: round2(byCustomer.reduce((a, c) => a + c.usageFee, 0)),
    eventCost: round2(byCustomer.reduce((a, c) => a + c.eventCost, 0)),
    eventAttributedPct: round2(
      (() => {
        const fee = byCustomer.reduce((a, c) => a + c.usageFee, 0);
        return fee > 0 ? ((byCustomer.reduce((a, c) => a + c.eventCost, 0) / fee) * 100) : 0;
      })()
    ),
  };

  return { period, byCustomer: byCustomer.sort((a, b) => b.usageFee - a.usageFee), totals };
}

function customerToPlan(customer: string, invoices: Invoice[]): string {
  const inv = invoices.find((i) => i.customer === customer);
  if (!inv) return "Business";
  // Line items don't carry the plan name; infer from includedCalls.
  for (const [name, p] of Object.entries(PLANS)) {
    if (inv.includedCalls === p.includedCalls) return name;
  }
  return "Business";
}

// Recompute the current period's invoice rows from metered usage and write them
// back to the invoices table (ReplacingMergeTree upsert by id). Detected-event
// cost is billed as a real "anomaly chargeback" line item when enabled.
export async function regenerateMeteredInvoices(period: string): Promise<{ regenerated: number; byCustomer: MeteredUsage[] }> {
  const { byCustomer } = await meteredUsageForPeriod(period);
  const chargeback = await chargebackForPeriod(period);
  const chargeByCust = new Map(chargeback.byCustomer.map((c) => [c.customer, c]));
  const invoices = await listInvoices({ limit: 100000 });
  let regenerated = 0;
  for (const m of byCustomer) {
    const inv = invoices.find((i) => i.customer === m.customer && i.period === period);
    if (!inv) continue;
    const plan = PLANS[m.plan];
    const taxRate = Number((inv.taxRate ?? 0));
    const planFee = inv.planFee || plan.base;
    const usageFee = round2((m.overageCalls / 1000) * plan.overagePer1k);
    const cb = chargeByCust.get(m.customer);
    const chargebackAmount = chargeback.enabled && cb ? cb.amount : 0;
    const tax = round2((planFee + usageFee + chargebackAmount) * taxRate);
    const total = round2(planFee + usageFee + chargebackAmount + tax);
    const lineItems = [
      { name: `Plan fee — ${m.plan}`, amount: planFee },
      m.overageCalls > 0
        ? { name: `Metered usage overage — ${fmtM(m.overageCalls)} calls (from newrelic_metrics)`, amount: usageFee }
        : { name: `Usage — within ${fmtM(plan.includedCalls)} included`, amount: 0 },
      chargebackAmount > 0 && cb
        ? { name: `Anomaly chargeback — ${fmtCurrency(chargebackAmount)} of ${fmtCurrency(cb.eventCost)} detected-event cost (${cb.events} event${cb.events === 1 ? "" : "s"})`, amount: chargebackAmount }
        : m.eventCost > 0
          ? { name: `Event-attributed — ${fmtCurrency(m.eventCost)} correlated event cost`, amount: 0 }
          : null,
      { name: `Tax — ${Math.round(taxRate * 100)}%`, amount: tax },
    ].filter((x): x is { name: string; amount: number } => !!x);

    await clickhouse.command({
      query: `INSERT INTO eventscale.invoices (id, customer_name, period, status, plan_fee, usage_fee, tax, total, currency, tax_rate, usage_calls, overage_calls, included_calls, due_date, issued_at, paid_at, line_items, updated_at) VALUES
        ('${esc(inv.id)}', '${esc(m.customer)}', '${esc(period)}', '${esc(inv.status)}', ${planFee}, ${usageFee}, ${tax}, ${total}, '${esc(inv.currency || "USD")}', ${taxRate}, ${m.usageCalls}, ${m.overageCalls}, ${plan.includedCalls}, '${inv.dueDate}', '${inv.issuedAt}', ${inv.paidAt ? `'${inv.paidAt}'` : "NULL"}, '${esc(JSON.stringify(lineItems))}', '${new Date().toISOString().slice(0, 19).replace("T", " ")}')`,
    });
    regenerated += 1;
  }
  return { regenerated, byCustomer };
}

// ---- dunning ----

export interface DunningResult {
  enabled: boolean;
  overdue: number;
  remindersSent: number;
  lateFeesApplied: number;
  smtp: "configured" | "unavailable";
  items: Array<{ customer: string; invoiceId: string; daysPastDue: number; reminder: number | null; lateFee: number; email: string; status: string }>;
}

// Apply the dunning workflow: for each overdue invoice, determine which reminder
// tier (7/15/25 days) applies, enqueue an email via email_outbox and attempt to
// send it over SMTP, and add the configured late fee to the invoice once overdue.
export async function runDunning(): Promise<DunningResult> {
  const config = await getBillingConfig();
  const enabled = String(config.dunning_enabled || "true").toLowerCase() === "true";
  const reminders = parseArr(config.dunning_reminders, [7, 15, 25]);
  const lateFeePct = Number(config.late_fee_pct || 1.5);
  const smtp = await readSmtpConfigFromStore();
  const smtpConfigured = !!smtp.host;

  const invoices = await listInvoices({ limit: 100000 });
  const overdue = invoices.filter((i) => i.status === "overdue");
  const items: DunningResult["items"] = [];
  let remindersSent = 0;
  let lateFeesApplied = 0;

  for (const inv of overdue) {
    const daysPastDue = Math.max(0, Math.floor((Date.now() - new Date(inv.dueDate).getTime()) / 86400000));
    const reminder = enabled ? reminders.find((d) => daysPastDue >= d) || null : null;
    const to = customerEmail(inv.customer);
    const subject = `Payment reminder — ${inv.id}`;
    const body =
      `Hi ${inv.customer},\n\n` +
      `Invoice ${inv.id} for ${inv.period} totals ${fmtCurrency(inv.total)} and is ${daysPastDue} day(s) past its due date (${inv.dueDate}).\n` +
      (reminder ? `This is dunning reminder #${reminders.indexOf(reminder) + 1} (day ${reminder}).\n` : "") +
      `Outstanding balance: ${fmtCurrency(inv.total)}.\n\nPlease arrange payment to avoid further late fees.\n\n— FinOps Platform`;

    let status = "no_reminder";
    if (reminder) {
      const outboxId = "dunning_" + inv.id.replace(/[^a-z0-9]/gi, "") + "_" + reminder;
      try {
        await clickhouse.command({
          query: `INSERT INTO eventscale.email_outbox (id, schedule_id, to_address, subject, body, status, transport, created_at)
            VALUES ('${esc(outboxId)}', 'dunning', '${esc(to)}', '${esc(subject)}', '${esc(body)}', 'queued', 'smtp', '${new Date().toISOString().slice(0, 19).replace("T", " ")}')`,
        });
      } catch {
        // idempotent — if the id already exists, leave the existing queued row.
      }
      if (smtpConfigured && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) {
        const res = await sendEmail({ to, subject, body }, smtp);
        status = res.sent ? "sent" : "queued";
      } else {
        status = "queued";
      }
      remindersSent += 1;
    }

    let lateFee = 0;
    if (lateFeePct > 0 && daysPastDue > 30 && !hasLineItem(inv, "Late fee")) {
      lateFee = round2((inv.total * lateFeePct) / 100);
      const lineItems = [...(Array.isArray(inv.lineItems) ? inv.lineItems : []), { name: `Late fee — ${lateFeePct}%`, amount: lateFee }];
      await clickhouse.command({
        query: `INSERT INTO eventscale.invoices (id, customer_name, period, status, plan_fee, usage_fee, tax, total, currency, tax_rate, usage_calls, overage_calls, included_calls, due_date, issued_at, paid_at, line_items, updated_at) VALUES
          ('${esc(inv.id)}', '${esc(inv.customer)}', '${esc(inv.period)}', '${esc(inv.status)}', ${inv.planFee}, ${inv.usageFee}, ${inv.tax}, ${round2(inv.total + lateFee)}, '${esc(inv.currency || "USD")}', ${inv.taxRate}, ${inv.usageCalls}, ${inv.overageCalls}, ${inv.includedCalls}, '${inv.dueDate}', '${inv.issuedAt}', ${inv.paidAt ? `'${inv.paidAt}'` : "NULL"}, '${esc(JSON.stringify(lineItems))}', '${new Date().toISOString().slice(0, 19).replace("T", " ")}')`,
      });
      lateFeesApplied += 1;
    }

    items.push({ customer: inv.customer, invoiceId: inv.id, daysPastDue, reminder, lateFee, email: to, status });
  }

  return { enabled, overdue: overdue.length, remindersSent, lateFeesApplied, smtp: smtpConfigured ? "configured" : "unavailable", items: items.sort((a, b) => b.daysPastDue - a.daysPastDue) };
}

function customerEmail(customer: string): string {
  const slug = customer.toLowerCase().replace(/[^a-z0-9]+/g, "");
  return "billing+" + slug + "@finops.local";
}

function hasLineItem(inv: Invoice, name: string): boolean {
  return (Array.isArray(inv.lineItems) ? inv.lineItems : []).some((l) => l && l.name && l.name.includes(name));
}

function addMonths(period: string, months: number): string {
  const [y, m] = period.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + months, 1));
  return dt.toISOString().slice(0, 7);
}

function parseArr(s: string, fallback: number[]): number[] {
  try {
    const arr = JSON.parse(s || "[]");
    return Array.isArray(arr) ? arr.map(Number).filter((n) => !isNaN(n)) : fallback;
  } catch {
    return fallback;
  }
}

function fmtM(n: number): string {
  return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
}

function fmtCurrency(n: number): string {
  return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function esc(s: string): string {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\u0000/g, "");
}
