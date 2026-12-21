import { chInsertRows, chSelect } from "@/lib/clickhouse";
import { ensureSchema } from "@/lib/schema";

export async function upsertFxRate(from: string, to: string, rate: number, asOf = new Date()) {
  await ensureSchema();
  await chInsertRows("eventscale.fx_rates", [
    { as_of: asOf.toISOString().slice(0, 10), from_ccy: from.toUpperCase(), to_ccy: to.toUpperCase(), rate },
  ]);
}

export async function fxToUsd(amount: number, ccy: string): Promise<number> {
  const cur = (ccy || "USD").toUpperCase();
  if (cur === "USD") return amount;
  try {
    const rows = await chSelect<{ rate: number }>(
      `SELECT rate FROM eventscale.fx_rates WHERE from_ccy = {from:String} AND to_ccy = 'USD' ORDER BY as_of DESC LIMIT 1`,
      { from: cur }
    );
    if (rows.length) return amount * Number(rows[0].rate);
  } catch {
    /* ignore */
  }
  return amount;
}
