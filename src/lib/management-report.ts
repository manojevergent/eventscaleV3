// Management cost report: Customer × Region × Month pivot matching the
// executive spreadsheet format.
//
//   Customer | Region | 1-Jan-26 | 1-Feb-26 | ... | 1-Dec-26 | Total 2026
//   Sony     | India  |    -     |    -     | ... |  9,856   |  34,141
//   No Event | India  |    -     |   ...    |     |          | Reasons to be provided.
//   Optimization | India | ...   |          |     |          |
//   Total    |        |  75,661  | ...      |     |          | 869,356
//
// Accuracy contract: Customer rows + "No Event" rows partition 100% of the
// resource_cost ledger for each month — the Total row reconciles to the ledger
// exactly (verified via `reconciliation.delta`, which must be 0.00).

import { clickhouse } from "@/lib/clickhouse";
import { getRegionLabel, normalizeAwsService } from "@/lib/region-constants";
import { listRecommendations } from "@/lib/recommendations";

export type ReportRowKind = "customer" | "no-event" | "optimization" | "total";

export interface ManagementReportRow {
  kind: ReportRowKind;
  customer: string;
  region: string;
  regionLabel: string;
  values: number[]; // one entry per month, 0 when no spend
  total: number;
  note?: string;
}

export interface ManagementReport {
  year: number;
  months: Array<{ key: string; label: string }>; // "2026-01", "1-Jan-26"
  rows: ManagementReportRow[];
  totals: {
    ledgerTotal: number;
    rowSum: number;
    delta: number; // must be 0 for a perfect reconciliation
    customerTotal: number;
    noEventTotal: number;
    optimizationTotal: number;
  };
  generatedAt: string;
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function esc(s: string): string {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\u0000/g, "");
}

export async function buildManagementReport(year?: number): Promise<ManagementReport> {
  const now = new Date();
  const y = year && year > 2000 && year <= now.getFullYear() + 1 ? Math.floor(year) : now.getFullYear();

  // 1. Month buckets for the year
  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const months = monthNames.map((m, i) => ({
    key: `${y}-${String(i + 1).padStart(2, "0")}`,
    label: `1-${m}-${String(y).slice(2)}`,
  }));
  const monthIndex = new Map(months.map((m, i) => [m.key, i]));

  const yearStart = `${y}-01-01 00:00:00`;
  const yearEnd = `${y}-12-31 23:59:59`;
  const dateClause = `timestamp >= '${yearStart}' AND timestamp <= '${yearEnd}'`;

  // 2. Monthly cost per region per service from the ledger
  const costRes = await clickhouse.query({
    query: `SELECT
        toStartOfMonth(timestamp) AS month_ts,
        region,
        service,
        sum(cost_usd) AS cost
      FROM eventscale.resource_cost
      WHERE ${dateClause}
      GROUP BY month_ts, region, service`,
    format: "JSONEachRow",
  });
  const costRows = (await costRes.json()) as Array<{ month_ts: string; region: string; service: string; cost: string }>;

  // 3. Customer asset weights per region + service (same attribution rule as
  //    the region/customer drilldown so figures reconcile across views)
  const weightRes = await clickhouse.query({
    query: `SELECT
        a.region AS region,
        a.service AS service,
        if(c.name != '', c.name, '') AS customer,
        sum(a.est_monthly_cost * l.share) AS weight
      FROM eventscale.infra_assets a FINAL
      LEFT JOIN eventscale.customer_asset_links l FINAL ON a.id = l.asset_id AND l.unlinked = 0
      LEFT JOIN eventscale.customers c FINAL ON l.customer_id = c.id
      GROUP BY a.region, a.service, customer`,
    format: "JSONEachRow",
  });
  const weightRows = (await weightRes.json()) as Array<{ region: string; service: string; customer: string; weight: string }>;

  // weight map: region|normalizedService -> { customer -> share }
  const shareMap = new Map<string, Map<string, number>>();
  for (const w of weightRows) {
    const key = `${w.region}|${normalizeAwsService(w.service)}`;
    let m = shareMap.get(key);
    if (!m) {
      m = new Map();
      shareMap.set(key, m);
    }
    const cust = w.customer || "Platform / Shared";
    m.set(cust, (m.get(cust) || 0) + Math.max(0.1, Number(w.weight) || 0));
  }

  // 4. Attribute each (month, region, service) cost to customers.
  //    All arithmetic is done in INTEGER CENTS so the partition is exact:
  //    every source row is counted exactly once, in exactly one cell, with no
  //    floating-point drift. Delta vs the ledger is therefore 0 by construction.
  const rowMap = new Map<string, { kind: ReportRowKind; customer: string; region: string; values: number[] }>();
  const getRow = (kind: ReportRowKind, customer: string, region: string) => {
    const key = `${kind}|${customer}|${region}`;
    let r = rowMap.get(key);
    if (!r) {
      r = { kind, customer, region, values: new Array(12).fill(0) };
      rowMap.set(key, r);
    }
    return r;
  };

  let ledgerTotalCents = 0;

  for (const cr of costRows) {
    const costCents = Math.round((Number(cr.cost) || 0) * 100);
    if (costCents === 0) continue;
    ledgerTotalCents += costCents;

    const monthKey = String(cr.month_ts).slice(0, 7);
    const mi = monthIndex.get(monthKey);
    if (mi === undefined) continue; // outside the requested year

    const norm = normalizeAwsService(cr.service);
    const shares = shareMap.get(`${cr.region}|${norm}`);

    if (!shares || shares.size === 0) {
      getRow("no-event", "No Event", cr.region).values[mi] += costCents;
      continue;
    }

    const totalWeight = Array.from(shares.values()).reduce((a, b) => a + b, 0);
    // Largest-remainder allocation in integer cents: each customer gets
    // floor(share), then the leftover cents (from flooring) go to the largest
    // fractional parts — guarantees allocated cents == costCents exactly.
    const alloc = Array.from(shares.entries()).map(([cust, weight]) => {
      const exact = totalWeight > 0 ? (costCents * weight) / totalWeight : 0;
      return { cust, base: Math.floor(exact), frac: exact - Math.floor(exact) };
    });
    let allocated = alloc.reduce((a, x) => a + x.base, 0);
    alloc.sort((a, b) => b.frac - a.frac);
    let ai = 0;
    while (allocated < costCents && alloc.length > 0) {
      alloc[ai % alloc.length].base += 1;
      allocated += 1;
      ai += 1;
    }

    for (const a of alloc) {
      if (a.base <= 0) continue;
      if (a.cust === "Platform / Shared") {
        getRow("no-event", "No Event", cr.region).values[mi] += a.base;
      } else {
        getRow("customer", a.cust, cr.region).values[mi] += a.base;
      }
    }
  }

  // 5. Convert cent-accumulated cells into final rows (values are cents ÷ 100;
  //    row totals are the exact sum of the row's printed monthly cells).
  const finalRows = new Map<string, ManagementReportRow>();
  for (const [key, r] of rowMap.entries()) {
    const values = r.values.map((c) => c / 100);
    finalRows.set(key, {
      kind: r.kind,
      customer: r.customer,
      region: r.region,
      regionLabel: getRegionLabel(r.region),
      values,
      total: round2(values.reduce((a, b) => a + b, 0)),
      ...(r.kind === "no-event" ? { note: "Reasons to be provided." } : {}),
    });
  }
  void round2;

  // 6. Optimization savings per region (informational — identified savings,
  //    not deducted from the ledger total)
  let optimizationTotal = 0;
  try {
    const { recommendations } = await listRecommendations();
    const optByRegion = new Map<string, number>();
    for (const rec of recommendations) {
      const region = rec.region || "unknown";
      optByRegion.set(region, (optByRegion.get(region) || 0) + (rec.monthlySavings || 0));
      optimizationTotal += rec.monthlySavings || 0;
    }
    for (const [region, savings] of optByRegion.entries()) {
      const key = `optimization|Optimization|${region}`;
      let row = finalRows.get(key);
      if (!row) {
        row = {
          kind: "optimization",
          customer: "Optimization",
          region,
          regionLabel: getRegionLabel(region),
          values: new Array(12).fill(0),
          total: 0,
          note: "Identified savings (informational, not deducted from ledger).",
        };
        finalRows.set(key, row);
      }
      // Savings identified now; attribute to the current month column.
      const currentMonth = `${y}-${String(now.getMonth() + 1).padStart(2, "0")}`;
      const mi = monthIndex.get(currentMonth) ?? 0;
      row.values[mi] = round2(row.values[mi] + savings);
      row.total = round2(row.values.reduce((a, b) => a + b, 0));
    }
    optimizationTotal = round2(optimizationTotal);
  } catch (err) {
    console.error("[management-report] optimization rows failed:", err);
  }

  // 7. Assemble rows in the executive order: customers (by total desc),
  //    No Event, Optimization, then the Total row.
  const all = Array.from(finalRows.values());
  const customers = all
    .filter((r) => r.kind === "customer")
    .sort((a, b) => b.total - a.total || a.customer.localeCompare(b.customer));
  const noEvents = all
    .filter((r) => r.kind === "no-event")
    .sort((a, b) => b.total - a.total || a.region.localeCompare(b.region));
  const optimizations = all
    .filter((r) => r.kind === "optimization")
    .sort((a, b) => b.total - a.total || a.region.localeCompare(b.region));

  // 8. Total row = exact sum of customer + no-event cells (integer-cents
  //    partition of the ledger, so this reconciles with delta == 0).
  const totalValues = new Array(12).fill(0);
  for (const r of [...customers, ...noEvents]) {
    for (let i = 0; i < 12; i++) totalValues[i] += r.values[i];
  }
  const totalRow: ManagementReportRow = {
    kind: "total",
    customer: "Total",
    region: "",
    regionLabel: "",
    values: totalValues.map((c) => round2(c)),
    total: round2(totalValues.reduce((a, b) => a + b, 0)),
  };

  const customerTotal = round2(customers.reduce((a, r) => a + r.total, 0));
  const noEventTotal = round2(noEvents.reduce((a, r) => a + r.total, 0));

  return {
    year: y,
    months,
    rows: [...customers, ...noEvents, ...optimizations, totalRow],
    totals: {
      ledgerTotal: ledgerTotalCents / 100,
      rowSum: totalRow.total,
      delta: round2(ledgerTotalCents / 100 - totalRow.total),
      customerTotal,
      noEventTotal,
      optimizationTotal,
    },
    generatedAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// CSV export (Excel-compatible: UTF-8 BOM, comma separated, "-" for zeros)
// ---------------------------------------------------------------------------

const num = (v: number): string => (v ? String(Math.round(v)) : "-");

function csvFooter(report: ManagementReport): string[] {
  return [
    "",
    `"Accuracy check: ledger total",,,,,,,,,${report.totals.ledgerTotal.toFixed(2)}`,
    `"Reconciliation delta (must be 0)",,,,,,,,,${report.totals.delta.toFixed(2)}`,
  ];
}

/** Detailed: one row per customer × region. */
export function managementReportToCsv(report: ManagementReport): string {
  const lines: string[] = [];
  lines.push(`Management Cost Report ${report.year}`);
  lines.push(`Generated,${new Date(report.generatedAt).toISOString()}`);
  lines.push("");
  const header = ["Customer", "Region", ...report.months.map((m) => m.label), `Total ${report.year}`, "Notes"];
  lines.push(header.join(","));
  for (const r of report.rows) {
    lines.push([
      `"${r.customer}"`,
      `"${r.regionLabel || r.region}"`,
      ...r.values.map(num),
      num(r.total),
      `"${r.note || ""}"`,
    ].join(","));
  }
  lines.push(...csvFooter(report));
  return lines.join("\r\n");
}

/** Summary: one row per customer (all regions consolidated). */
export function managementReportToSummaryCsv(report: ManagementReport): string {
  const lines: string[] = [];
  lines.push(`Management Cost Report ${report.year} — Summary (all regions consolidated)`);
  lines.push(`Generated,${new Date(report.generatedAt).toISOString()}`);
  lines.push("");
  const header = ["Customer", ...report.months.map((m) => m.label), `Total ${report.year}`, "Notes"];
  lines.push(header.join(","));

  // Consolidate customer rows by name across all regions
  const byCustomer = new Map<string, { values: number[]; note?: string }>();
  for (const r of report.rows) {
    if (r.kind === "total") continue;
    const key = r.kind === "no-event" ? "__no-event__" : r.kind === "optimization" ? "__optimization__" : r.customer;
    const existing = byCustomer.get(key);
    if (existing) {
      for (let i = 0; i < 12; i++) existing.values[i] += r.values[i];
    } else {
      byCustomer.set(key, { values: [...r.values], note: r.note });
    }
  }

  // Customer rows sorted by total desc
  const customerEntries = Array.from(byCustomer.entries())
    .filter(([k]) => k !== "__no-event__" && k !== "__optimization__")
    .map(([customer, d]) => ({ customer, ...d, total: d.values.reduce((a, b) => a + b, 0) }))
    .sort((a, b) => b.total - a.total);

  for (const r of customerEntries) {
    lines.push([`"${r.customer}"`, ...r.values.map(num), num(r.total), `""`].join(","));
  }

  const noEvent = byCustomer.get("__no-event__");
  if (noEvent) {
    const total = noEvent.values.reduce((a, b) => a + b, 0);
    lines.push([`"No Event"`, ...noEvent.values.map(num), num(total), `"${noEvent.note || ""}"`].join(","));
  }

  const opt = byCustomer.get("__optimization__");
  if (opt) {
    const total = opt.values.reduce((a, b) => a + b, 0);
    lines.push([`"Optimization"`, ...opt.values.map(num), num(total), `"Identified savings (informational)"`].join(","));
  }

  // Total row
  const totalRow = report.rows.find((r) => r.kind === "total");
  if (totalRow) {
    lines.push([`"Total"`, ...totalRow.values.map(num), num(totalRow.total), `""`].join(","));
  }

  lines.push(...csvFooter(report));
  return lines.join("\r\n");
}
