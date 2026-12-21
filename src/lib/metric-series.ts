import { chSelect } from "@/lib/clickhouse";

const HOUR_MS = 3600000;

export type MetricKind = "requests" | "cost";
export type MetricPeriod = "1d" | "7d";

export interface MetricPoint {
  time: string;
  current: number;
  previous: number;
  change: number;
}

export interface MetricSeries {
  metric: MetricKind;
  period: MetricPeriod;
  series: MetricPoint[];
}

function round(n: number, digits = 2) {
  const f = Math.pow(10, digits);
  return Math.round(n * f) / f;
}

function parseChTime(t: unknown): number {
  const s = String(t ?? "").trim();
  if (!s) return NaN;
  return new Date(s.replace(" ", "T") + (s.includes("Z") ? "" : "Z")).getTime();
}

function formatChTime(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

function label(ms: number, period: MetricPeriod): string {
  const iso = new Date(ms).toISOString();
  if (period === "7d") return `${iso.slice(5, 10)} ${iso.slice(11, 16)}`;
  return iso.slice(11, 16);
}

const METRICS = {
  cost: { table: "resource_cost", col: "cost_usd" },
  requests: { table: "newrelic_metrics", col: "calls_per_minute" },
} as const;

// Load an hourly trend series from a ledger table.
//
// Each ledger row is a facet's rate/cost at a point in time (a per-customer,
// per-transaction, per-region row for traffic; a per-resource row for cost).
// The total at a point in time is therefore SUM(...), not AVG(...). We sum all
// facets per timestamp first (this includes every region), then average the
// timestamp totals into hourly buckets. Averages would otherwise silently
// divide total traffic by the number of facets, which both under-reports the
// headline number and randomises it as the facet mix changes.
export async function getMetricSeries(metric: MetricKind, period: MetricPeriod): Promise<MetricSeries> {
  const points = period === "7d" ? 168 : 24;
  const spec = METRICS[metric];

  let rows: Array<{ time: string; v: string | number }> = [];
  try {
    // Anchor the window to the newest row in the ledger. Both metrics are
    // snapshots written independently of page views and can lag behind now().
    const anchorRows = await chSelect<{ latest: string }>(
      `SELECT max(timestamp) AS latest FROM eventscale.${spec.table}`
    );
    const latestMs = parseChTime(anchorRows[0]?.latest);
    if (Number.isFinite(latestMs) && latestMs > 0) {
      const anchorHourMs = Math.floor(latestMs / HOUR_MS) * HOUR_MS;
      // Fetch the current window plus the immediately preceding comparison
      // window (2 * points hourly buckets).
      const startMs = anchorHourMs - (2 * points - 1) * HOUR_MS;
      const endMs = anchorHourMs + HOUR_MS;
      rows = await chSelect<{ time: string; v: string | number }>(
        `SELECT toStartOfHour(timestamp) AS time, avg(bucket_value) AS v
          FROM (
            SELECT timestamp, sum(${spec.col}) AS bucket_value
            FROM eventscale.${spec.table}
            WHERE timestamp >= {start:String} AND timestamp < {end:String}
            GROUP BY timestamp
          )
          GROUP BY time
          ORDER BY time`,
        { start: formatChTime(startMs), end: formatChTime(endMs) }
      );
    }
  } catch (err) {
    console.error("[metrics] ClickHouse query failed:", err);
  }

  const byTime = new Map<number, number>();
  for (const r of rows) {
    const ms = parseChTime(r.time);
    if (Number.isFinite(ms)) byTime.set(ms, Number(r.v) || 0);
  }

  const series: MetricPoint[] = [];
  if (byTime.size > 0) {
    const anchorHourMs = Math.max(...Array.from(byTime.keys()));
    for (let i = points - 1; i >= 0; i--) {
      const timeMs = anchorHourMs - i * HOUR_MS;
      if (!byTime.has(timeMs)) continue;
      const current = byTime.get(timeMs) || 0;
      const previous = byTime.get(timeMs - points * HOUR_MS) || 0;
      series.push({
        time: label(timeMs, period),
        current: round(current),
        previous: round(previous),
        change: round(((current - previous) / (previous || 1)) * 100),
      });
    }
  }

  return { metric, period, series };
}
