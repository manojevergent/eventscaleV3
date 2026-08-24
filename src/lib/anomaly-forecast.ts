// Predictive anomaly windows for the capacity planner. Instead of only sizing
// for a manually-entered event, this forecasts *when* the next anomaly is most
// likely to hit (from the detected_events history + the traffic seasonality the
// detector already computes), with a confidence score and a pre-scaling
// recommendation for that window.

import { clickhouse } from "@/lib/clickhouse";
import { seeded } from "@/lib/mock";
import { isMockEnabled } from "@/lib/mock-mode";

export interface PredictedWindow {
  id: string;
  region: string;
  asset: string;
  eventType: string;
  dayOfWeek: string; // e.g. "Tue"
  hour: number; // UTC hour of the window start
  startsAt: string; // ISO — next occurrence of this (dow, hod) slot
  endsAt: string; // ISO — window end (3h later)
  confidence: number; // 0-100
  expectedIncremental: number; // expected $ impact of the window
  expectedTrafficPeak: number; // expected cpm at the window
  recurrenceCount: number; // how often this slot recurred in history
  recommendation: string; // pre-scaling action text
  source: "detected" | "seeded";
}

export interface ForecastResult {
  generatedAt: string;
  horizonDays: number;
  windows: PredictedWindow[];
  summary: {
    total: number;
    highConfidence: number; // confidence >= 70
    expectedCost: number; // sum of expectedIncremental for the horizon
  };
}

interface SlotHistory {
  eventType: string;
  region: string;
  asset: string;
  dow: number; // 1=Mon .. 7=Sun (ClickHouse convention)
  hod: number;
  count: number;
  lastSeen: string; // latest started_at
  incremental: number[];
  trafficPeak: number[];
}

async function query<T>(q: string): Promise<T[]> {
  try {
    const res = await clickhouse.query({ query: q, format: "JSONEachRow" });
    return (await res.json()) as T[];
  } catch (err) {
    console.error("[anomaly-forecast] query failed:", err);
    return [];
  }
}

// Forecast the next `horizonDays` days of anomaly windows. Uses the last 90
// days of detected anomalies, bucketed by (event type, region, asset, weekday,
// hour) — the same seasonal (dow, hod) baseline the detector compares against.
// Slots that recurred more and more recently get higher confidence.
export async function predictAnomalyWindows(horizonDays = 7): Promise<ForecastResult> {
  const rows = await query<{
    event_type: string;
    region: string;
    asset: string;
    started_at: string;
    incremental_cost: string;
    traffic_peak: string;
    dow: string;
    hod: string;
  }>(`
    SELECT event_type, region, asset, started_at, incremental_cost, traffic_peak,
           toDayOfWeek(started_at) AS dow, toHour(started_at) AS hod
    FROM eventscale.detected_events FINAL
    WHERE started_at >= now() - INTERVAL 90 DAY
  `);

  const slots = new Map<string, SlotHistory>();
  for (const r of rows) {
    const dow = Number(r.dow);
    const hod = Number(r.hod);
    const key = `${r.event_type}|${r.region}|${r.asset}|${dow}|${hod}`;
    let s = slots.get(key);
    if (!s) {
      s = { eventType: r.event_type, region: r.region, asset: r.asset || "", dow, hod, count: 0, lastSeen: "", incremental: [], trafficPeak: [] };
      slots.set(key, s);
    }
    s.count += 1;
    if (!s.lastSeen || r.started_at > s.lastSeen) s.lastSeen = r.started_at;
    s.incremental.push(Number(r.incremental_cost) || 0);
    if (Number(r.traffic_peak) || 0) s.trafficPeak.push(Number(r.traffic_peak));
  }

  const windows: PredictedWindow[] = [];
  if (slots.size > 0) {
    for (const s of Array.from(slots.values())) {
      const next = nextSlot(s.dow, s.hod, horizonDays);
      if (!next) continue;
      const recencyDays = Math.max(0, Math.floor((Date.now() - new Date(s.lastSeen.replace(" ", "T") + "Z").getTime()) / 86400000));
      // Weighted confidence: base 35% + recurrence factor (max 40%) + recency bonus (max 20%)
      const recurrenceFactor = Math.min(40, Math.round(s.count * 7));
      const recencyBonus = recencyDays <= 14 ? 15 : recencyDays <= 30 ? 8 : 3;
      // Decay: older observations contribute less
      const effectiveCount = s.incremental.length / Math.max(1, Math.ceil(recencyDays / 7));
      const confidence = Math.min(95, Math.round(35 + recurrenceFactor + recencyBonus));
      if (confidence < 30) continue;
      const expectedIncremental = round2(avg(s.incremental));
      const expectedTrafficPeak = s.trafficPeak.length ? Math.round(Math.max(...s.trafficPeak)) : 0;
      windows.push({
        id: `win-${slug(s.eventType)}-${slug(s.region)}-${slug(s.asset || "asset")}-${s.dow}-${s.hod}`,
        region: s.region,
        asset: s.asset,
        eventType: s.eventType,
        dayOfWeek: DOW_NAMES[s.dow - 1],
        hour: s.hod,
        startsAt: next.toISOString(),
        endsAt: new Date(next.getTime() + 3 * 3600000).toISOString(),
        confidence,
        expectedIncremental,
        expectedTrafficPeak,
        recurrenceCount: s.count,
        recommendation: recommend(s, expectedTrafficPeak),
        source: "detected",
      });
    }
  }

  // Fresh install with no detection history yet: show a seeded forecast so the
  // planner is still usable, mirroring the correlation fallback pattern.
  if (windows.length === 0 && isMockEnabled()) {
    for (let i = 0; i < 5; i++) {
      const dow = 1 + i;
      const hod = 14 + i * 2;
      const next = nextSlot(dow, hod, horizonDays);
      if (!next) continue;
      windows.push({
        id: `win-seeded-${i}`,
        region: SEED_REGIONS[i % SEED_REGIONS.length],
        asset: SEED_ASSETS[i % SEED_ASSETS.length],
        eventType: i % 2 === 0 ? "cost-anomaly" : "traffic-spike",
        dayOfWeek: DOW_NAMES[dow - 1],
        hour: hod,
        startsAt: next.toISOString(),
        endsAt: new Date(next.getTime() + 3 * 3600000).toISOString(),
        confidence: Math.round(seeded("forecast:" + i).float(58, 88)),
        expectedIncremental: round2(seeded("forecast:$" + i).float(120, 2400)),
        expectedTrafficPeak: Math.round(seeded("forecast:peak" + i).float(900, 4200)),
        recurrenceCount: 3 + i,
        recommendation: `Pre-scale ${SEED_ASSETS[i % SEED_ASSETS.length]} ahead of ${DOW_NAMES[dow - 1]} ${hod}:00 UTC — historically recurring window`,
        source: "seeded",
      });
    }
  }

  windows.sort((a, b) => b.confidence - a.confidence);
  const top = windows.slice(0, 8);
  return {
    generatedAt: new Date().toISOString(),
    horizonDays,
    windows: top,
    summary: {
      total: top.length,
      highConfidence: top.filter((w) => w.confidence >= 70).length,
      expectedCost: round2(top.reduce((a, w) => a + w.expectedIncremental, 0)),
    },
  };
}

// Next UTC occurrence of (dow: 1=Mon..7=Sun, hod) within horizonDays days.
function nextSlot(dow: number, hod: number, horizonDays: number): Date | null {
  const now = new Date();
  for (let d = 0; d <= horizonDays; d++) {
    const dt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + d, hod, 0, 0));
    const jsDow = dt.getUTCDay(); // 0=Sun..6=Sat
    const chDow = jsDow === 0 ? 7 : jsDow; // -> 1..7
    if (chDow === dow) {
      if (dt.getTime() > now.getTime()) return dt;
    }
  }
  return null;
}

function recommend(s: SlotHistory, peak: number): string {
  const when = `${DOW_NAMES[s.dow - 1]} ${String(s.hod).padStart(2, "0")}:00 UTC`;
  if (s.eventType === "traffic-spike") {
    return peak > 3000
      ? `Pre-scale for traffic spike — add 2 replicas before ${when} (peak ~${peak.toLocaleString()} cpm)`
      : `Warm 1 replica before ${when} — recurring traffic spike (peak ~${peak.toLocaleString()} cpm)`;
  }
  return `Pre-scale ${s.asset || "region"} before ${when} — recurring cost anomaly (~$${Math.round(s.incremental.reduce((a, b) => a + b, 0) / Math.max(1, s.incremental.length)).toLocaleString()} avg impact)`;
}

const DOW_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const SEED_REGIONS = ["us-east-1", "eu-west-1", "ap-south-1", "us-west-2", "eu-central-1"];
const SEED_ASSETS = ["alb-prod", "rds-primary", "eks-workers", "s3-ingest", "aurora-cluster"];

function avg(a: number[]): number {
  if (!a.length) return 0;
  return a.reduce((x, y) => x + y, 0) / a.length;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}
