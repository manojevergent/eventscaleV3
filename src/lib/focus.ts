import { chInsertRows, chSelect } from "@/lib/clickhouse";
import { ensureSchema } from "@/lib/schema";

export interface FocusRow {
  charge_period_start: string;
  billed_cost: number;
  effective_cost: number;
  billing_currency: string;
  provider_name: string;
  service_name: string;
  region: string;
  resource_id: string;
  sub_account_id: string;
  charge_category: string;
  tags: string;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') inQuotes = false;
      else cell += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n") {
      row.push(cell.replace(/\r$/, ""));
      if (row.some((x) => x.length)) rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell.length || row.length) {
    row.push(cell.replace(/\r$/, ""));
    rows.push(row);
  }
  return rows;
}

function col(header: string[], name: string, aliases: string[]): number {
  const want = [name, ...aliases].map((s) => s.toLowerCase().replace(/[^a-z0-9]/g, ""));
  return header.findIndex((h) => want.includes(h.toLowerCase().replace(/[^a-z0-9]/g, "")));
}

export async function ingestFocusCsv(csv: string): Promise<{ rows: number }> {
  await ensureSchema();
  const table = parseCsv(csv);
  if (table.length < 2) return { rows: 0 };
  const header = table[0];
  const iStart = col(header, "ChargePeriodStart", ["UsageStartDate", "lineItem/UsageStartDate", "date"]);
  const iBilled = col(header, "BilledCost", ["lineItem/UnblendedCost", "UnblendedCost", "cost"]);
  const iEff = col(header, "EffectiveCost", ["lineItem/NetUnblendedCost", "AmortizedCost", "netCost"]);
  const iCcy = col(header, "BillingCurrency", ["pricing/currency", "currency"]);
  const iProv = col(header, "ProviderName", ["lineItem/ProductCode", "vendor"]);
  const iSvc = col(header, "ServiceName", ["product/servicename", "product/ProductName", "service"]);
  const iReg = col(header, "RegionId", ["product/region", "region"]);
  const iRes = col(header, "ResourceId", ["lineItem/ResourceId", "resource"]);
  const iAcct = col(header, "SubAccountId", ["lineItem/UsageAccountId", "account"]);
  const iCat = col(header, "ChargeCategory", ["lineItem/LineItemType"]);
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  const { fxToUsd } = await import("@/lib/fx");
  const values: Record<string, unknown>[] = [];
  for (const r of table.slice(1)) {
    const startRaw = iStart >= 0 ? r[iStart] : "";
    const start = startRaw ? new Date(startRaw) : new Date();
    if (Number.isNaN(start.getTime())) continue;
    const billedRaw = Number(iBilled >= 0 ? r[iBilled] : 0) || 0;
    const effectiveRaw = Number(iEff >= 0 ? r[iEff] : billedRaw) || billedRaw;
    const ccy = (iCcy >= 0 ? r[iCcy] : "USD") || "USD";
    const billed = await fxToUsd(billedRaw, ccy);
    const effective = await fxToUsd(effectiveRaw, ccy);
    values.push({
      charge_period_start: start.toISOString().slice(0, 19).replace("T", " "),
      charge_period_end: start.toISOString().slice(0, 19).replace("T", " "),
      billed_cost: billed,
      effective_cost: effective,
      billing_currency: (iCcy >= 0 ? r[iCcy] : "USD") || "USD",
      provider_name: (iProv >= 0 ? r[iProv] : "unknown") || "unknown",
      service_name: (iSvc >= 0 ? r[iSvc] : "unknown") || "unknown",
      region: iReg >= 0 ? r[iReg] || "" : "",
      resource_id: iRes >= 0 ? r[iRes] || "" : "",
      sub_account_id: iAcct >= 0 ? r[iAcct] || "" : "",
      charge_category: iCat >= 0 ? r[iCat] || "" : "",
      tags: "{}",
      ingested_at: now,
    });
  }
  const chunk = 2000;
  for (let i = 0; i < values.length; i += chunk) {
    await chInsertRows("eventscale.focus_line_items", values.slice(i, i + chunk));
  }
  return { rows: values.length };
}

export async function focusHasData(): Promise<boolean> {
  try {
    const rows = await chSelect<{ c: string }>("SELECT count() AS c FROM eventscale.focus_line_items");
    return Number(rows[0]?.c || 0) > 0;
  } catch {
    return false;
  }
}

export async function focusSeries(days: number, groupBy: string): Promise<Array<{ day: string; group: string; cost: number }>> {
  const groupExpr =
    groupBy === "region"
      ? "region"
      : groupBy === "account"
        ? "sub_account_id"
        : "service_name";
  try {
    return await chSelect<{ day: string; group: string; cost: number }>(
      `SELECT toDate(charge_period_start) AS day, ${groupExpr} AS group, sum(effective_cost) AS cost
        FROM eventscale.focus_line_items
        WHERE charge_period_start >= now() - INTERVAL {days:UInt32} DAY
        GROUP BY day, group
        ORDER BY day`,
      { days }
    );
  } catch {
    return [];
  }
}
