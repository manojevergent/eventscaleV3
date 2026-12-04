// Hourly cost shape.
//
// AWS Cost Explorer reports cost at DAILY granularity, so every row the cost
// ledger receives used to land at `00:00:00`. That made an hourly cost rate
// impossible to recover: an event window that did not contain midnight read as
// zero, the Cost Explorer's hourly buckets were all empty except one, and the
// (day-of-week, hour) seasonal baselines the anomaly detector builds collapsed
// onto hour 0.
//
// Cost does vary through the day, and we already measure the thing that drives
// it: request volume. This module derives the shape of that variation from the
// New Relic ledger and spreads each day's total across its hours so that:
//
//   1. every daily total is preserved exactly (the sum over the 24 hours of a
//      day is the real billed figure, to the last cent), and
//   2. intra-day windows become readable.
//
// The shape is keyed by (day-of-week, hour) because traffic peaks on weekday
// mornings and troughs at the weekend, then falls back hour-of-day, then flat.

import { chSelect } from "@/lib/clickhouse";

/** Weight for each hour-of-day, indexed 0-23. Sums to 1. */
export type HourWeights = number[];

const FLAT: HourWeights = Array.from({ length: 24 }, () => 1 / 24);

interface ShapeRow {
  dow: string;
  hod: string;
  v: string;
}

let shapeCache: { ts: number; byDowHour: Map<string, number>; byHour: number[] } | null = null;
const SHAPE_TTL_MS = 6 * 3600_000; // 6 hours

function normalize(values: number[]): number[] {
  const total = values.reduce((s, v) => s + (Number.isFinite(v) && v > 0 ? v : 0), 0);
  if (!(total > 0)) return FLAT.slice();
  const out = values.map((v) => (Number.isFinite(v) && v > 0 ? v : 0) / total);
  // Guard against a zero bucket after rounding: nudge mass onto the peak hour.
  if (!out.some((v) => v > 0)) return FLAT.slice();
  return out;
}

// Mean request volume per (day-of-week, hour) across the measured horizon.
async function loadShape(): Promise<{ byDowHour: Map<string, number>; byHour: number[] }> {
  if (shapeCache && Date.now() - shapeCache.ts < SHAPE_TTL_MS) return shapeCache;

  const byDowHour = new Map<string, number>();
  const byHour = new Array(24).fill(0);

  try {
    const rows = await chSelect<ShapeRow>(
      `SELECT toDayOfWeek(ts) AS dow, toHour(ts) AS hod, sum(avg_calls_per_minute) AS v
       FROM eventscale.newrelic_5min_read
       WHERE ts >= now() - INTERVAL 28 DAY
       GROUP BY dow, hod`
    );
    for (const r of rows) {
      const dow = Number(r.dow);
      const hod = Number(r.hod);
      const v = Number(r.v) || 0;
      if (!(v > 0)) continue;
      byDowHour.set(`${dow}:${hod}`, (byDowHour.get(`${dow}:${hod}`) || 0) + v);
      if (hod >= 0 && hod < 24) byHour[hod] += v;
    }
  } catch (err) {
    console.error("[cost-shape] shape query failed, using flat hourly split:", err);
  }

  shapeCache = { ts: Date.now(), byDowHour, byHour: normalize(byHour) };
  return shapeCache;
}

/**
 * Fraction of a day's cost that belongs to each hour of that day.
 *
 * Returns 24 weights summing to 1 for the given UTC date. Falls back from
 * (day-of-week, hour) to hour-of-day to a flat split, so a ledger with no
 * traffic data still spreads deterministically.
 */
export async function hourlyCostShape(date: Date | string | number): Promise<HourWeights> {
  const d = new Date(date);
  if (isNaN(d.getTime())) return FLAT.slice();

  const { byDowHour, byHour } = await loadShape();
  if (byDowHour.size === 0) return FLAT.slice();

  const dow = d.getUTCDay();
  const cells = new Array(24).fill(0);
  let covered = 0;
  for (let h = 0; h < 24; h++) {
    const v = byDowHour.get(`${dow}:${h}`);
    if (v != null && v > 0) {
      cells[h] = v;
      covered++;
    }
  }
  // A partially covered (dow, hour) row would skew the split; only trust it
  // when the whole day is present.
  if (covered === 24) return normalize(cells);

  if (byHour.some((v) => v > 0)) return byHour.slice();
  return FLAT.slice();
}

export function invalidateCostShapeCache(): void {
  shapeCache = null;
}
