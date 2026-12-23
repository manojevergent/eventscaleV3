// Hourly cost shape derived from the measured New Relic traffic profile.
// AWS Cost Explorer reports daily totals, so each day's total is distributed
// across its 24 hours using the day-of-week/hour request-volume shape. The
// weights sum to 1 per day, preserving each daily billed total exactly while
// making hourly buckets/baselines meaningful.

import { chSelect } from "@/lib/clickhouse";

export type HourWeights = number[];

const FLAT: HourWeights = Array.from({ length: 24 }, () => 1 / 24);

interface ShapeRow {
  dow: string;
  hod: string;
  v: string;
}

let shapeCache: { ts: number; byDowHour: Map<string, number>; byHour: number[] } | null = null;
const SHAPE_TTL_MS = 6 * 3600_000;

function normalize(values: number[]): number[] {
  const total = values.reduce((s, v) => s + (Number.isFinite(v) && v > 0 ? v : 0), 0);
  if (!(total > 0)) return FLAT.slice();
  const out = values.map((v) => (Number.isFinite(v) && v > 0 ? v : 0) / total);
  if (!out.some((v) => v > 0)) return FLAT.slice();
  return out;
}

async function loadShape(): Promise<{ byDowHour: Map<string, number>; byHour: number[] }> {
  if (shapeCache && Date.now() - shapeCache.ts < SHAPE_TTL_MS) return shapeCache;

  const byDowHour = new Map<string, number>();
  const byHour = new Array(24).fill(0);

  try {
    const rows = await chSelect<ShapeRow>(
      `SELECT toDayOfWeek(timestamp) AS dow, toHour(timestamp) AS hod, sum(calls_per_minute) AS v
       FROM eventscale.newrelic_metrics
       WHERE timestamp >= (SELECT max(timestamp) FROM eventscale.newrelic_metrics) - INTERVAL 28 DAY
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
  if (covered === 24) return normalize(cells);
  if (byHour.some((v) => v > 0)) return byHour.slice();
  return FLAT.slice();
}

export function invalidateCostShapeCache(): void {
  shapeCache = null;
}
