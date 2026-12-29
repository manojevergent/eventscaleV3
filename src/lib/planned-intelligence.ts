// Planned-event intelligence: sync freshness, overlaps/duplicates, mapping
// suggestions, approvals, forecasting, similarity, guardrails and debriefs.

import { chInsertRows, chSelect } from "@/lib/clickhouse";
import { ensureSchema } from "@/lib/schema";
import { parseEventMs as parseMs, titleSimilarity } from "@/lib/event-dedupe";
import { listPlannedEvents, type PlannedEvent } from "@/lib/calendar";
import { analyzeEventCost, analyzePlannedEvents, measureWindow, type EventCostAnalysis } from "@/lib/event-calendar";
import {
  customerTokens,
  listCustomerRecords,
  matchCustomerFromText,
  type CustomerRecord,
} from "@/lib/customer-assets";
import { listBudgets } from "@/lib/budgets";
import { getBillingConfig } from "@/lib/billing";
import { listCommitments } from "@/lib/commitments";
import { capacityFleet } from "@/lib/capacity";

const HOUR_MS = 3600000;
const DAY_MS = 86400000;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function chIso(value: string | null | undefined): string | null {
  const ms = parseMs(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function nowCh(): string {
  return new Date().toISOString().slice(0, 19).replace("T", " ");
}

async function safeSelect<T>(sql: string, params?: Record<string, unknown>): Promise<T[]> {
  try {
    return await chSelect<T>(sql, params);
  } catch (err) {
    console.error("[planned-intelligence] query failed:", err);
    return [];
  }
}

// ---------------------------------------------------------------------------
// Sync / data freshness
// ---------------------------------------------------------------------------

export interface CalendarSyncStatus {
  lastCalendarSync: string | null;
  lastCostDataAt: string | null;
  hoursSinceCostData: number | null;
  costFreshness: "fresh" | "stale" | "no-data";
  eventCount: number;
  ignoredCount: number;
  manualOverrideCount: number;
  generatedAt: string;
}

export async function getCalendarSyncStatus(): Promise<CalendarSyncStatus> {
  await ensureSchema();
  const [calendarRows, costRows, eventRows, overrideRows] = await Promise.all([
    safeSelect<{ v: string | null }>(
      `SELECT max(imported_at) AS v FROM eventscale.google_calendar_events FINAL`
    ),
    safeSelect<{ v: string | null }>(`SELECT max(timestamp) AS v FROM eventscale.resource_cost`),
    safeSelect<{ c: string }>(
      `SELECT count() AS c FROM eventscale.google_calendar_events FINAL`
    ),
    safeSelect<{ source: string; customer_name: string; c: string }>(
      `SELECT argMax(source, updated_at) AS source, argMax(customer_name, updated_at) AS customer_name, count() AS c
       FROM eventscale.calendar_event_customers GROUP BY event_id`
    ),
  ]);

  const lastCalendarSync = chIso(calendarRows[0]?.v);
  const lastCostDataAt = chIso(costRows[0]?.v);
  const costMs = parseMs(costRows[0]?.v);
  const hoursSinceCostData = Number.isFinite(costMs)
    ? Math.round(((Date.now() - costMs) / HOUR_MS) * 10) / 10
    : null;
  const costFreshness: CalendarSyncStatus["costFreshness"] =
    hoursSinceCostData == null
      ? "no-data"
      : hoursSinceCostData <= 26
        ? "fresh"
        : "stale";
  let ignoredCount = 0;
  let manualOverrideCount = 0;
  for (const r of overrideRows) {
    // overrideRows returns one row per event (grouped), so count manually below
    if (r.customer_name === "__IGNORE__") ignoredCount++;
    if (r.source === "manual") manualOverrideCount++;
  }
  return {
    lastCalendarSync,
    lastCostDataAt,
    hoursSinceCostData,
    costFreshness,
    eventCount: Number(eventRows[0]?.c) || 0,
    ignoredCount,
    manualOverrideCount,
    generatedAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Overlap / duplicate detection
// ---------------------------------------------------------------------------

export interface EventWarning {
  overlaps: Array<{ id: string; summary: string; startsAt: string; endsAt: string }>;
  duplicateOf?: string;
  isDuplicate: boolean;
}

function isDuplicatePair(a: PlannedEvent, b: PlannedEvent, aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  const startDiff = Math.abs(aStart - bStart);
  const endDiff = Math.abs(aEnd - bEnd);
  if (startDiff > 10 * 60000) return false;
  const sameSummary = a.summary.trim().toLowerCase() === b.summary.trim().toLowerCase();
  if (startDiff <= 15 * 60000 && endDiff <= 15 * 60000 && sameSummary) return true;
  if (endDiff <= 90 * 60000 && titleSimilarity(a.summary, b.summary) >= 0.78) return true;
  return false;
}

export function computeEventWarnings(events: PlannedEvent[]): Record<string, EventWarning> {
  const out: Record<string, EventWarning> = {};
  const relevant = events
    .filter((e) => e.customer && e.customer !== "__IGNORE__")
    .slice()
    .sort((a, b) => parseMs(a.startsAt) - parseMs(b.startsAt) || a.id.localeCompare(b.id));
  for (const e of relevant) out[e.id] = { overlaps: [], isDuplicate: false };

  const indexById = new Map(relevant.map((e, i) => [e.id, i]));
  const parent = relevant.map((_, i) => i);
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    while (parent[x] !== x) { const next = parent[x]; parent[x] = r; x = next; }
    return r;
  };
  const union = (a: number, b: number) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  // Sync-time exact duplicates already carry dedupeOf; prefer their stored
  // canonical event even if title/duration heuristics would pick another.
  const forcedCanonical = new Set<string>();
  for (const e of relevant) {
    if (!e.dedupeOf) continue;
    const canonicalIdx = indexById.get(e.dedupeOf);
    if (canonicalIdx == null) continue;
    forcedCanonical.add(e.dedupeOf);
    union(indexById.get(e.id)!, canonicalIdx);
  }

  const overlapPairs: Array<[number, number]> = [];
  for (let i = 0; i < relevant.length; i++) {
    const a = relevant[i];
    const aStart = parseMs(a.startsAt);
    const aEnd = parseMs(a.endsAt);
    if (!Number.isFinite(aStart) || !Number.isFinite(aEnd)) continue;
    for (let j = i + 1; j < relevant.length; j++) {
      const b = relevant[j];
      const bStart = parseMs(b.startsAt);
      if (bStart >= aEnd) break; // sorted by start: no later event can overlap a
      if (a.customer !== b.customer) continue;
      const bEnd = parseMs(b.endsAt);
      if (!(aStart < bEnd && aEnd > bStart)) continue;
      if (isDuplicatePair(a, b, aStart, aEnd, bStart, bEnd)) {
        union(i, j);
      } else {
        overlapPairs.push([i, j]);
      }
    }
  }

  // Pick one canonical event per duplicate component: keep the longest
  // duration (captures the full event window), then earliest start, then ID.
  const components = new Map<number, number[]>();
  for (let i = 0; i < relevant.length; i++) {
    const root = find(i);
    const list = components.get(root) || [];
    list.push(i);
    components.set(root, list);
  }
  for (const indices of components.values()) {
    if (indices.length <= 1) continue;
    const sorted = indices.slice().sort((ia, ib) => {
      const a = relevant[ia], b = relevant[ib];
      const aForced = forcedCanonical.has(a.id) ? 1 : 0;
      const bForced = forcedCanonical.has(b.id) ? 1 : 0;
      if (aForced !== bForced) return bForced - aForced;
      const durA = parseMs(a.endsAt) - parseMs(a.startsAt);
      const durB = parseMs(b.endsAt) - parseMs(b.startsAt);
      if (durB !== durA) return durB - durA;
      const startDiff = parseMs(a.startsAt) - parseMs(b.startsAt);
      if (startDiff !== 0) return startDiff;
      return a.id.localeCompare(b.id);
    });
    const canonical = relevant[sorted[0]];
    for (const idx of sorted.slice(1)) {
      const dup = relevant[idx];
      out[dup.id].duplicateOf = canonical.id;
      out[dup.id].isDuplicate = true;
    }
  }

  for (const [ia, ib] of overlapPairs) {
    const a = relevant[ia], b = relevant[ib];
    // Duplicate components are already flagged; don't also count them as overlaps.
    if (find(ia) === find(ib)) continue;
    out[a.id].overlaps.push({ id: b.id, summary: b.summary, startsAt: b.startsAt, endsAt: b.endsAt });
    out[b.id].overlaps.push({ id: a.id, summary: a.summary, startsAt: a.startsAt, endsAt: a.endsAt });
  }
  return out;
}

export function computeDuplicateGroups(events: PlannedEvent[]): Array<{ canonicalId: string; eventIds: string[] }> {
  const warnings = computeEventWarnings(events);
  const groups = new Map<string, string[]>();
  for (const ev of events) {
    const w = warnings[ev.id];
    if (w?.duplicateOf) {
      const g = groups.get(w.duplicateOf) || [w.duplicateOf];
      g.push(ev.id);
      groups.set(w.duplicateOf, g);
    }
  }
  return Array.from(groups.entries()).map(([canonicalId, eventIds]) => ({ canonicalId, eventIds }));
}

export function resolveDuplicateIgnoreIds(
  events: PlannedEvent[],
  keepIds: string[] = [],
  explicitIgnoreIds: string[] = []
): { ignoreIds: string[]; groups: number } {
  const warningIds = new Set(events.map((e) => e.id));
  const targetIndex = new Set(keepIds.filter((id) => warningIds.has(id)));
  const groups = computeDuplicateGroups(events);
  const ignore = new Set<string>();
  const scopedToKeep = keepIds.length > 0;
  for (const group of groups) {
    // If the caller supplied chosen keep IDs, only resolve the groups those
    // choices belong to (don't touch duplicate groups outside the current view).
    if (scopedToKeep && !group.eventIds.some((id) => targetIndex.has(id))) continue;
    const keep = group.eventIds.find((id) => targetIndex.has(id)) || group.canonicalId;
    for (const id of group.eventIds) {
      if (id !== keep) ignore.add(id);
    }
  }
  for (const id of explicitIgnoreIds) {
    if (warningIds.has(id)) ignore.add(id);
  }
  return { ignoreIds: Array.from(ignore), groups: groups.length };
}

// ---------------------------------------------------------------------------
// Smart mapping suggestions + saved rules
// ---------------------------------------------------------------------------

export interface PlannedEventRule {
  id: string;
  pattern: string;
  matchType: "contains" | "regex" | "startsWith";
  customerId: string;
  customerName: string;
  priority: number;
  createdBy: string;
  updatedAt: string;
}

export async function listEventRules(): Promise<PlannedEventRule[]> {
  await ensureSchema();
  const rows = await safeSelect<{
    id: string; pattern: string; match_type: string; customer_id: string;
    customer_name: string; priority: string | number; created_by: string; updated_at: string;
  }>(`SELECT id, pattern, match_type, customer_id, customer_name, priority, created_by, updated_at
      FROM eventscale.planned_event_rules FINAL ORDER BY priority ASC, pattern ASC`);
  return rows.map((r) => ({
    id: r.id,
    pattern: r.pattern,
    matchType: (r.match_type || "contains") as PlannedEventRule["matchType"],
    customerId: r.customer_id,
    customerName: r.customer_name,
    priority: Number(r.priority) || 100,
    createdBy: r.created_by || "",
    updatedAt: r.updated_at,
  }));
}

export async function upsertEventRule(input: {
  id?: string;
  pattern: string;
  matchType?: PlannedEventRule["matchType"];
  customerId: string;
  customerName: string;
  priority?: number;
  createdBy?: string;
}): Promise<PlannedEventRule> {
  await ensureSchema();
  const id = input.id || "rule_" + Math.random().toString(36).slice(2, 10);
  const now = nowCh();
  await chInsertRows("eventscale.planned_event_rules", [
    {
      id,
      pattern: input.pattern.trim(),
      match_type: input.matchType || "contains",
      customer_id: input.customerId,
      customer_name: input.customerName,
      priority: input.priority ?? 100,
      created_by: input.createdBy || "",
      updated_at: now,
    },
  ]);
  return {
    id,
    pattern: input.pattern.trim(),
    matchType: input.matchType || "contains",
    customerId: input.customerId,
    customerName: input.customerName,
    priority: input.priority ?? 100,
    createdBy: input.createdBy || "",
    updatedAt: now,
  };
}

export async function deleteEventRule(id: string): Promise<void> {
  await ensureSchema();
  try {
    await safeSelect(`ALTER TABLE eventscale.planned_event_rules DELETE WHERE id = {id:String}`, { id });
  } catch (err) {
    console.error("[planned-intelligence] delete rule failed:", err);
  }
}

export interface CustomerSuggestion {
  eventId: string;
  customerId: string;
  customerName: string;
  confidence: number;
  reason: string;
  source: "rule" | "match" | "fuzzy";
}

function ruleMatches(rule: PlannedEventRule, text: string): boolean {
  const hay = text.toLowerCase();
  const pattern = rule.pattern.toLowerCase();
  if (!pattern) return false;
  if (rule.matchType === "regex") {
    try {
      return new RegExp(rule.pattern, "i").test(text);
    } catch {
      return false;
    }
  }
  if (rule.matchType === "startsWith") return hay.trimStart().startsWith(pattern);
  return hay.includes(pattern);
}

export function suggestCustomerForEvent(
  ev: PlannedEvent,
  customers: CustomerRecord[],
  rules: PlannedEventRule[]
): CustomerSuggestion | null {
  const text = `${ev.summary} ${ev.description || ""} ${ev.location || ""}`;
  for (const rule of rules) {
    if (!ruleMatches(rule, text)) continue;
    const customer = customers.find((c) => c.id === rule.customerId) || customers.find((c) => c.name.toLowerCase() === rule.customerName.toLowerCase());
    if (customer) {
      return {
        eventId: ev.id,
        customerId: customer.id,
        customerName: customer.name,
        confidence: 98,
        reason: `Saved rule "${rule.pattern}"`,
        source: "rule",
      };
    }
  }
  const direct = matchCustomerFromText(text, customers);
  if (direct) {
    return {
      eventId: ev.id,
      customerId: direct.customer.id,
      customerName: direct.customer.name,
      confidence: 90,
      reason: `Matched token "${direct.alias}"`,
      source: "match",
    };
  }
  // Lightweight fuzzy token overlap fallback.
  const words = new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3));
  let best: { customer: CustomerRecord; score: number; token: string } | null = null;
  for (const customer of customers) {
    const tokens = customerTokens(customer.name, customer.aliases).filter((t) => t.length >= 3);
    for (const token of tokens) {
      if (words.has(token)) {
        const score = token.length;
        if (!best || score > best.score) best = { customer, score, token };
      }
    }
  }
  if (best) {
    return {
      eventId: ev.id,
      customerId: best.customer.id,
      customerName: best.customer.name,
      confidence: Math.min(85, 45 + best.score * 5),
      reason: `Fuzzy token "${best.token}"`,
      source: "fuzzy",
    };
  }
  return null;
}

export async function getEventSuggestions(
  events: PlannedEvent[],
  customersParam?: CustomerRecord[]
): Promise<Record<string, CustomerSuggestion>> {
  const [customers, rules] = await Promise.all([
    customersParam ? Promise.resolve(customersParam) : listCustomerRecords(),
    listEventRules(),
  ]);
  const out: Record<string, CustomerSuggestion> = {};
  for (const ev of events) {
    if (ev.customerId === "__IGNORE__" || ev.customer === "__IGNORE__") continue;
    if (ev.customerId) continue; // already explicitly linked
    const suggestion = suggestCustomerForEvent(ev, customers, rules);
    if (suggestion) out[ev.id] = suggestion;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Approval workflow
// ---------------------------------------------------------------------------

export interface EventApproval {
  eventId: string;
  status: "draft" | "pending" | "approved" | "rejected";
  estimatedCost: number;
  approvedCost: number;
  requestedBy: string;
  approvedBy: string;
  note: string;
  updatedAt: string;
}

export async function getEventApproval(eventId: string): Promise<EventApproval | null> {
  await ensureSchema();
  const rows = await safeSelect<{
    event_id: string; status: string; estimated_cost: string | number; approved_cost: string | number;
    requested_by: string; approved_by: string; note: string; updated_at: string;
  }>(`SELECT event_id, status, estimated_cost, approved_cost, requested_by, approved_by, note, updated_at
      FROM eventscale.planned_event_approvals FINAL WHERE event_id = {id:String} LIMIT 1`, { id: eventId });
  const r = rows[0];
  if (!r) return null;
  return {
    eventId: r.event_id,
    status: (r.status || "pending") as EventApproval["status"],
    estimatedCost: Number(r.estimated_cost) || 0,
    approvedCost: Number(r.approved_cost) || 0,
    requestedBy: r.requested_by || "",
    approvedBy: r.approved_by || "",
    note: r.note || "",
    updatedAt: r.updated_at,
  };
}

export async function setEventApproval(input: {
  eventId: string;
  status: EventApproval["status"];
  estimatedCost?: number;
  approvedCost?: number;
  requestedBy?: string;
  approvedBy?: string;
  note?: string;
}): Promise<EventApproval> {
  await ensureSchema();
  const existing = await getEventApproval(input.eventId);
  const now = nowCh();
  const next: EventApproval = {
    eventId: input.eventId,
    status: input.status,
    estimatedCost: input.estimatedCost ?? existing?.estimatedCost ?? 0,
    approvedCost: input.approvedCost ?? existing?.approvedCost ?? 0,
    requestedBy: input.requestedBy ?? existing?.requestedBy ?? "",
    approvedBy: input.approvedBy ?? existing?.approvedBy ?? "",
    note: input.note ?? existing?.note ?? "",
    updatedAt: now,
  };
  await chInsertRows("eventscale.planned_event_approvals", [
    {
      event_id: next.eventId,
      status: next.status,
      estimated_cost: next.estimatedCost,
      approved_cost: next.approvedCost,
      requested_by: next.requestedBy,
      approved_by: next.approvedBy,
      note: next.note,
      updated_at: now,
    },
  ]);
  return next;
}

// ---------------------------------------------------------------------------
// Forecasting + similarity
// ---------------------------------------------------------------------------

export interface SimilarEvent {
  eventId: string;
  summary: string;
  startsAt: string;
  endsAt: string;
  expectedTraffic: number;
  durationHours: number;
  incrementalCost: number;
  actualCost: number;
  similarity: number;
}

export interface EventForecast {
  estimatedIncrementalCost: number;
  low: number;
  high: number;
  confidence: number;
  method: string;
  basisCount: number;
  similarEvents: SimilarEvent[];
}

const forecastCache = new Map<string, { at: number; value: EventForecast }>();

function durationHours(ev: PlannedEvent): number {
  const d = (parseMs(ev.endsAt) - parseMs(ev.startsAt)) / HOUR_MS;
  return Number.isFinite(d) && d > 0 ? d : 1;
}

async function computeForecast(ev: PlannedEvent, analysis: EventCostAnalysis): Promise<EventForecast> {
  const cacheKey = `${ev.id}|${ev.startsAt}|${ev.expectedTraffic}|${ev.region}`;
  const cached = forecastCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 120000) return cached.value;

  const nowMs = Date.now();
  const evStart = parseMs(ev.startsAt);
  const evDur = durationHours(ev);
  const candidates = (await listPlannedEvents({
    fromIso: new Date((Number.isFinite(evStart) ? evStart : nowMs) - 180 * DAY_MS).toISOString(),
    toIso: new Date(Number.isFinite(evStart) ? evStart : nowMs).toISOString(),
    limit: 2500,
  })).filter((e) => e.id !== ev.id && e.customer === ev.customer && parseMs(e.endsAt) < nowMs);

  const scored = candidates.map((e) => {
    const eDur = durationHours(e);
    const trafficScore = 1 - Math.min(1, Math.abs(Math.log2((e.expectedTraffic + 1) / (ev.expectedTraffic + 1))) / 3);
    const durationScore = 1 - Math.min(1, Math.abs(eDur - evDur) / Math.max(evDur, eDur, 1));
    const regionScore = e.region === ev.region ? 1 : 0.5;
    const similarity = Math.round((trafficScore * 0.55 + durationScore * 0.25 + regionScore * 0.2) * 100);
    return { ev: e, similarity, duration: eDur };
  }).sort((a, b) => b.similarity - a.similarity).slice(0, 12);

  let similarEvents: SimilarEvent[] = [];
  if (scored.length) {
    const costs = await analyzePlannedEvents(scored.map((s) => s.ev));
    similarEvents = scored
      .map((s) => {
        const c = costs[s.ev.id];
        return {
          eventId: s.ev.id,
          summary: s.ev.summary,
          startsAt: s.ev.startsAt,
          endsAt: s.ev.endsAt,
          expectedTraffic: s.ev.expectedTraffic,
          durationHours: round2(s.duration),
          incrementalCost: c?.incrementalCostUsd ?? 0,
          actualCost: c?.totalCostUsd ?? 0,
          similarity: s.similarity,
        };
      })
      .filter((s) => s.actualCost > 0)
      .slice(0, 6);
  }

  const usable = similarEvents.filter((s) => s.incrementalCost > 0 || s.actualCost > 0);
  let value: EventForecast;
  if (usable.length) {
    const costPerHour = usable.map((s) => s.incrementalCost / Math.max(0.5, s.durationHours));
    const sorted = costPerHour.slice().sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    const avgTraffic = usable.reduce((a, s) => a + s.expectedTraffic, 0) / usable.length;
    const trafficFactor = Math.max(0.6, Math.min(1.6, (ev.expectedTraffic + 1) / (avgTraffic + 1)));
    const estimated = round2(Math.max(0, median * evDur * trafficFactor));
    const low = round2(Math.max(0, (sorted[0] ?? median) * evDur * trafficFactor));
    const high = round2(Math.max(estimated, (sorted[sorted.length - 1] ?? median) * evDur * trafficFactor));
    const avgSim = usable.reduce((a, s) => a + s.similarity, 0) / usable.length / 100;
    value = {
      estimatedIncrementalCost: estimated,
      low,
      high,
      confidence: Math.round(Math.min(95, 35 + usable.length * 8) * Math.max(0.5, avgSim)),
      method: "Historical similar events",
      basisCount: usable.length,
      similarEvents,
    };
  } else {
    const daily = analysis.dailyAvgUsd ?? 0;
    const baselineWindow = daily * (evDur / 24);
    const estimated = round2(baselineWindow * 0.15);
    value = {
      estimatedIncrementalCost: estimated,
      low: round2(baselineWindow * 0.08),
      high: round2(baselineWindow * 0.25),
      confidence: daily > 0 ? 25 : 5,
      method: daily > 0 ? "Baseline uplift heuristic" : "Insufficient history",
      basisCount: 0,
      similarEvents: [],
    };
  }
  forecastCache.set(cacheKey, { at: Date.now(), value });
  return value;
}

// ---------------------------------------------------------------------------
// Budget guardrails, capacity advice, chargeback & commitment awareness
// ---------------------------------------------------------------------------

async function buildBudgetGuardrail(customer: string, estimatedCost: number) {
  const budgets = await listBudgets().catch(() => []);
  if (!budgets.length) return null;
  const needle = customer.toLowerCase();
  const budget =
    budgets.find((b) => b.scope === "all") ||
    budgets.find((b) => `${b.name} ${b.scope} ${b.team}`.toLowerCase().includes(needle)) ||
    budgets[0];
  const projected = budget.forecast + estimatedCost;
  const utilizationPct = budget.amount > 0 ? round2((projected / budget.amount) * 100) : 0;
  const status: "on-track" | "at-risk" | "over" =
    utilizationPct >= 100 ? "over" : utilizationPct >= 85 ? "at-risk" : "on-track";
  return {
    budgetId: budget.id,
    budgetName: budget.name,
    budgetAmount: budget.amount,
    currentForecast: round2(budget.forecast),
    eventForecast: estimatedCost,
    projectedSpend: round2(projected),
    utilizationPct,
    status,
    message:
      status === "over"
        ? `Event pushes "${budget.name}" over budget by $${(projected - budget.amount).toFixed(2)}.`
        : status === "at-risk"
          ? `Event brings "${budget.name}" to ${utilizationPct.toFixed(1)}% of budget.`
          : `Within budget — projected ${utilizationPct.toFixed(1)}% of "${budget.name}".`,
  };
}

function buildCapacityAdvice(ev: PlannedEvent, analysis: EventCostAnalysis) {
  const expected = ev.expectedTraffic || 0;
  const observedPeak = analysis.trafficStats.maxPeak || 0;
  const peak = Math.max(expected, observedPeak);
  const recommendedPeakCapacity = Math.ceil((peak * 1.15) / 1000) * 1000;
  const headroomPct = 20;
  const targetCapacity = Math.round(recommendedPeakCapacity / (1 - headroomPct / 100));
  const trafficDeltaPct = expected > 0 ? round2(((observedPeak - expected) / expected) * 100) : 0;
  const advice: string[] = [];
  if (expected > 0) advice.push(`Size for ~${recommendedPeakCapacity.toLocaleString()} peak users (+15% over expected) with ${headroomPct}% headroom (~${targetCapacity.toLocaleString()} capacity).`);
  if (trafficDeltaPct > 10) advice.push(`Observed peak exceeded expected traffic by ${trafficDeltaPct}% — keep warm capacity for the final 30 minutes.`);
  if (analysis.wasScaled) advice.push("Infra scaled above baseline during this window; verify auto-scaling max limits before the next event.");
  if (!advice.length) advice.push("Expected traffic is not set — add a concurrency target to generate a sizing recommendation.");
  return {
    expectedTraffic: expected,
    observedPeak,
    recommendedPeakCapacity,
    targetCapacity,
    headroomPct,
    trafficDeltaPct,
    advice,
    plannerHref: "/dashboard/capacity-planner",
  };
}

async function buildChargebackAndCommitments(estimatedCost: number) {
  const [billingConfig, commitments] = await Promise.all([
    getBillingConfig().catch(() => ({}) as Record<string, string>),
    listCommitments().catch(() => [] as Array<Record<string, string | number>>),
  ]);
  const enabled = String(billingConfig.chargeback_enabled ?? "false") === "true";
  const rate = Number(billingConfig.chargeback_rate ?? 1) || 1;
  const coverages = commitments
    .map((c) => Number(c.coverage_pct))
    .filter((n) => Number.isFinite(n) && n > 0);
  const coveragePct = coverages.length ? round2(Math.min(100, coverages.reduce((a, b) => a + b, 0) / coverages.length)) : 0;
  return {
    chargeback: {
      enabled,
      rate,
      amount: enabled ? round2(estimatedCost * rate) : 0,
    },
    commitments: {
      coveragePct,
      onDemandExposurePct: round2(100 - coveragePct),
      note:
        coveragePct > 0
          ? `${coveragePct.toFixed(1)}% of recent spend is covered by commitments; incremental event capacity is largely on-demand.`
          : "No commitment coverage data available.",
    },
  };
}

// ---------------------------------------------------------------------------
// Full event insight bundle
// ---------------------------------------------------------------------------

export interface EventInsights {
  event: PlannedEvent;
  analysis: EventCostAnalysis;
  coverage: { coveragePct: number; hoursWithData: number; windowHours: number };
  warnings: EventWarning;
  approval: EventApproval | null;
  forecast: EventForecast;
  budget: Awaited<ReturnType<typeof buildBudgetGuardrail>>;
  capacity: ReturnType<typeof buildCapacityAdvice>;
  chargeback: { enabled: boolean; rate: number; amount: number };
  commitments: { coveragePct: number; onDemandExposurePct: number; note: string };
  anomalyExplanation: string[];
  idleWaste: {
    windowStart: string;
    windowEnd: string;
    tailIncrementalCost: number;
    hasData: boolean;
    message: string;
  } | null;
  debrief: {
    headline: string;
    summary: string[];
    recommendation: string;
  };
  fleet: {
    avgUtilization: number;
    avgHeadroom: number;
    atRisk: number;
    projectedPeak: number;
  } | null;
}

export async function getEventInsights(eventId: string, preOverride?: number, postOverride?: number): Promise<EventInsights | null> {
  const events = await listPlannedEvents({ ids: [eventId], limit: 1 });
  const ev = events[0];
  if (!ev) return null;

  const analysis = await analyzeEventCost(eventId, preOverride, postOverride);
  if (!analysis) return null;

  const pre = analysis.preBufferHours;
  const post = analysis.postBufferHours;
  const evStartMs = parseMs(ev.startsAt);
  const evEndMs = parseMs(ev.endsAt);
  const bufferedEndMs = evEndMs + post * HOUR_MS;

  const [nearbyEvents, approval, fleetRaw] = await Promise.all([
    listPlannedEvents({
      fromIso: new Date(evStartMs - 2 * DAY_MS).toISOString(),
      toIso: new Date(evEndMs + 2 * DAY_MS).toISOString(),
      limit: 2000,
    }),
    getEventApproval(eventId),
    capacityFleet().catch(() => null),
  ]);

  const warnings = computeEventWarnings(nearbyEvents)[eventId] || { overlaps: [], isDuplicate: false };

  const forecast = await computeForecast(ev, analysis);
  const [budget, capacity, idleWaste] = await Promise.all([
    buildBudgetGuardrail(ev.customer, forecast.estimatedIncrementalCost),
    Promise.resolve(buildCapacityAdvice(ev, analysis)),
    (async () => {
      const now = Date.now();
      const tailStart = Math.max(bufferedEndMs, evEndMs);
      if (!(tailStart < now - HOUR_MS) || !analysis.mapped || analysis.costSource === "unmapped") return null;
      const tailEnd = Math.min(tailStart + 4 * HOUR_MS, now);
      const manualHourly = ev.manualBaselineDailyUsd != null ? ev.manualBaselineDailyUsd / 24 : undefined;
      const tail = await measureWindow(tailStart, tailEnd, ev.region || undefined, manualHourly).catch(() => null);
      if (!tail) return null;
      const tailHours = round2((tailEnd - tailStart) / HOUR_MS);
      return {
        windowStart: new Date(tailStart).toISOString(),
        windowEnd: new Date(tailEnd).toISOString(),
        tailIncrementalCost: round2(tail.incrementalCostUsd),
        hasData: tail.hoursObserved > 0,
        message:
          tail.incrementalCostUsd > 0.5
            ? `After the event window, spend stayed $${tail.incrementalCostUsd.toFixed(2)} above baseline for ${tailHours}h — check for resources left running.`
            : `Post-event spend returned to baseline over the following ${tailHours}h.`,
      };
    })(),
  ]);

  const incremental = analysis.incrementalCostUsd ?? 0;
  const windowTotal = analysis.totalCostUsd ?? 0;
  const baselineWindow = analysis.baselineCostUsd ?? 0;
  const baselineCovered = analysis.baselineCoveredCostUsd ?? Math.max(0, windowTotal - incremental);
  const unusedBaseline = analysis.unusedBaselineUsd ?? Math.max(0, baselineWindow - baselineCovered);
  const { chargeback, commitments } = await buildChargebackAndCommitments(incremental || forecast.estimatedIncrementalCost);

  const coverage = {
    coveragePct: analysis.coveragePct ?? 0,
    hoursWithData: analysis.hoursWithData ?? 0,
    windowHours: analysis.windowHours ?? Math.max(0, (bufferedEndMs - (evStartMs - pre * HOUR_MS)) / HOUR_MS),
  };

  const explanation: string[] = [];
  if (!analysis.mapped) {
    explanation.push("Event is not mapped to a customer yet — assign a customer to attribute cost.");
  } else if (analysis.costSource === "no-ledger") {
    explanation.push("No cost ledger rows exist for this event window yet.");
  } else if (analysis.costSource === "fleet-estimated") {
    explanation.push(
      `Billing data unavailable — estimated from fleet run rate $${((analysis.hourlyBaselineUsd ?? 0) * 24).toFixed(2)}/day × ${(analysis.windowHours ?? 0).toFixed(1)}h.`
    );
  } else if (incremental > 0) {
    explanation.push(
      `Window total $${windowTotal.toFixed(2)} = $${baselineCovered.toFixed(2)} baseline-covered + $${incremental.toFixed(2)} above-baseline incremental${unusedBaseline > 0.01 ? `; $${unusedBaseline.toFixed(2)} of the $${baselineWindow.toFixed(2)} potential baseline was unused` : ""}.`
    );
  } else {
    explanation.push(
      `Window total $${windowTotal.toFixed(2)} stayed at/below the normal running rate of $${(analysis.hourlyBaselineUsd ?? 0).toFixed(2)}/hr (baseline-covered $${baselineCovered.toFixed(2)}; potential baseline $${baselineWindow.toFixed(2)}${unusedBaseline > 0.01 ? `, $${unusedBaseline.toFixed(2)} unused` : ""}); no above-baseline increment.`
    );
  }
  const topService = analysis.servicesBreakdown?.[0];
  if (topService) {
    explanation.push(`Largest service in window: ${topService.service} ($${topService.costUsd.toFixed(2)}, ${topService.sharePct}% of window cost).`);
  }
  const hourly = analysis.hourly || [];
  if (hourly.length) {
    const peakHour = hourly.reduce((best, h) => (h.cost > best.cost ? h : best), hourly[0]);
    const avgHour = hourly.reduce((a, h) => a + h.cost, 0) / hourly.length;
    explanation.push(
      `Peak spend hour: ${peakHour.hour.slice(0, 16).replace("T", " ")} UTC at $${peakHour.cost.toFixed(2)} (window hourly avg $${avgHour.toFixed(2)}).`
    );
    if (avgHour > 0 && peakHour.cost > avgHour * 1.6) {
      explanation.push("Spend concentrated sharply in one hour — likely a scale-out spike or late post-event cleanup.");
    }
  }
  const trafficDelta = analysis.trafficStats.vsExpectedPct;
  if (analysis.trafficStats.maxPeak > 0 && incremental > 0) {
    explanation.push(
      `Cost efficiency: $${((incremental / analysis.trafficStats.maxPeak) * 1000).toFixed(2)} incremental per 1,000 peak users.`
    );
  }
  if (trafficDelta > 10) {
    explanation.push(`Observed peak traffic beat expected by ${trafficDelta}%; scaling aligned with demand.`);
  } else if (trafficDelta < -15 && analysis.wasScaled) {
    explanation.push("Cost rose while traffic stayed below expected — check for pre-scaled or idle resources.");
  }
  if (coverage.coveragePct > 0 && coverage.coveragePct < 75) {
    explanation.push(`Only ${coverage.coveragePct}% of event-window hours have cost rows; cost may be incomplete.`);
  }
  if (warnings.isDuplicate) explanation.push("Possible duplicate of another event in the same window.");
  if (warnings.overlaps.length && !warnings.isDuplicate) {
    explanation.push(`Overlaps ${warnings.overlaps.length} other event(s) for this customer — avoid double-counting event cost.`);
  }
  if (idleWaste) explanation.push(idleWaste.message);

  const recommendation = !analysis.mapped
    ? "Link this event to a customer and re-calculate cost."
    : analysis.wasScaled
      ? `Pre-warm ${topService?.service || "the top service"} capacity before the window; incremental spend above baseline was $${incremental.toFixed(2)}.`
      : "Infrastructure did not scale above baseline; validate whether additional capacity is required for expected traffic.";

  const debriefSummary = [
    `${ev.summary} — ${ev.customer} · ${ev.region}`,
    `Window: ${analysis.windowStart} → ${analysis.windowEnd} (${analysis.windowHours.toFixed(1)}h incl. buffers)`,
    `Incremental cost: $${incremental.toFixed(2)} · Window total: $${windowTotal.toFixed(2)} · Baseline: $${baselineWindow.toFixed(2)}`,
    `Forecast: $${forecast.estimatedIncrementalCost.toFixed(2)} (${forecast.method}, confidence ${forecast.confidence}%)`,
    `Traffic peak: ${analysis.trafficStats.maxPeak.toLocaleString()} vs expected ${ev.expectedTraffic.toLocaleString()}`,
    `Coverage: ${coverage.coveragePct}% of hours`,
    ...(budget ? [`Budget guardrail: ${budget.message}`] : []),
    ...capacity.advice.slice(0, 2),
  ];

  return {
    event: ev,
    analysis,
    coverage,
    warnings,
    approval,
    forecast,
    budget,
    capacity,
    chargeback,
    commitments,
    anomalyExplanation: explanation,
    idleWaste,
    debrief: {
      headline: `${ev.customer} · ${ev.summary}`,
      summary: debriefSummary,
      recommendation,
    },
    fleet: fleetRaw
      ? {
          avgUtilization: fleetRaw.summary.avgUtilization,
          avgHeadroom: fleetRaw.summary.avgHeadroom,
          atRisk: fleetRaw.summary.atRisk,
          projectedPeak: fleetRaw.summary.projectedPeak,
        }
      : null,
  };
}
