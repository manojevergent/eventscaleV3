"use client";

import { useMemo, useState } from "react";
import {
  Activity,
  Clock3,
  Crosshair,
  DollarSign,
  MapPin,
  Rocket,
  Search,
  TrendingUp,
  TriangleAlert,
  Zap,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { EmptyChart, LoadingChart } from "@/components/charts";
import { fmtCompact, fmtCurrency, fmtDateTime, fmtDurationMin, fmtNumber } from "@/lib/format";
import type { EventTrafficSummary } from "@/lib/traffic-split";
import { cn } from "@/lib/utils";

// ---------------------------------------------------------------------------
// Event journal — a vertical storyboard timeline.
//
// Events are grouped by day down a central spine and rendered as cards, each
// with a type-coloured rail, an icon chip, a "when" bar showing where in the
// day the event sat, severity + status badges and the measured $ impact. The
// whole list is filterable by type, severity and free text, and active events
// pulse so in-flight incidents stand out at a glance.
//
// This replaces the old vis.js horizontal region-lane timeline.
// ---------------------------------------------------------------------------

interface EventItem {
  id: string;
  region: string;
  customer: string;
  type: string;
  status: string;
  startedAt: string;
  endedAt?: string | null;
  windowStart?: string;
  windowEnd?: string;
  summary: string;
  severity?: "low" | "medium" | "high";
  durationMin?: number | null;
  impact?: string;
  description?: string;
  traffic?: EventTrafficSummary | null;
}

interface EventTimelineProps {
  events: EventItem[];
  costById: Record<string, number>;
  loading?: boolean;
  onSelect: (e: EventItem) => void;
}

const TYPE_ICON: Record<string, LucideIcon> = {
  deploy: Rocket,
  "traffic-spike": TrendingUp,
  "cost-anomaly": TriangleAlert,
  capacity: Activity,
  incident: Crosshair,
};

const TYPE_LABEL: Record<string, string> = {
  deploy: "Deploy",
  "traffic-spike": "Traffic spike",
  "cost-anomaly": "Cost anomaly",
  capacity: "Capacity",
  incident: "Incident",
};

const TYPE_COLOR: Record<string, string> = {
  deploy: "#2563eb",
  "traffic-spike": "#d97706",
  "cost-anomaly": "#dc2626",
  capacity: "#0891b2",
  incident: "#7c3aed",
};

const SEVERITY: Record<string, { label: string; cls: "default" | "secondary" | "destructive" }> = {
  low: { label: "Low", cls: "secondary" },
  medium: { label: "Medium", cls: "default" },
  high: { label: "High", cls: "destructive" },
};

const STATUS: Record<string, { label: string; cls: "default" | "secondary" | "destructive" }> = {
  active: { label: "Active", cls: "default" },
  completed: { label: "Completed", cls: "secondary" },
  failed: { label: "Failed", cls: "destructive" },
};

interface DayGroup {
  date: string;
  label: string;
  isToday: boolean;
  events: EventItem[];
}

export function EventTimeline({ events, costById, loading, onSelect }: EventTimelineProps) {
  const [type, setType] = useState<string>("all");
  const [severity, setSeverity] = useState<string>("all");
  const [liveOnly, setLiveOnly] = useState(false);
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return events.filter((e) => {
      if (type !== "all" && e.type !== type) return false;
      if (severity !== "all" && e.severity !== severity) return false;
      if (liveOnly && e.status !== "active") return false;
      if (q && ![e.customer, e.region, e.id, e.summary, TYPE_LABEL[e.type] || e.type].some((f) => f.toLowerCase().includes(q))) return false;
      return true;
    });
  }, [events, type, severity, liveOnly, query]);

  const typeCounts = useMemo(() => {
    const m: Record<string, number> = {};
    for (const e of events) m[e.type] = (m[e.type] || 0) + 1;
    return m;
  }, [events]);

  const days = useMemo<DayGroup[]>(() => {
    const groups = new Map<string, DayGroup>();
    for (const e of filtered) {
      const d = new Date(e.startedAt);
      const dateKey = d.toLocaleDateString("en-CA"); // YYYY-MM-DD local
      const todayKey = new Date().toLocaleDateString("en-CA");
      let g = groups.get(dateKey);
      if (!g) {
        g = {
          date: dateKey,
          label: d.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }),
          isToday: dateKey === todayKey,
          events: [],
        };
        groups.set(dateKey, g);
      }
      g.events.push(e);
    }
    return Array.from(groups.values())
      .sort((a, b) => (a.date < b.date ? 1 : -1))
      .map((g) => ({ ...g, events: g.events.sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1)) }));
  }, [filtered]);

  const totalCost = useMemo(() => filtered.reduce((s, e) => s + (costById[e.id] || 0), 0), [filtered, costById]);
  const liveCount = events.filter((e) => e.status === "active").length;

  return (
    <div className="space-y-4">
      {/* toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <TypePill label="All" active={type === "all"} count={events.length} onClick={() => setType("all")} />
          {Object.entries(typeCounts).map(([t, c]) => (
            <TypePill key={t} label={TYPE_LABEL[t] || t} active={type === t} count={c} color={TYPE_COLOR[t]} icon={TYPE_ICON[t]} onClick={() => setType(type === t ? "all" : t)} />
          ))}
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button
            onClick={() => setLiveOnly((v) => !v)}
            className={cn(
              "cursor-pointer inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
              liveOnly ? "border-red-400/50 bg-red-500/10 text-red-600" : "text-muted-foreground hover:bg-muted"
            )}
          >
            <span className={cn("h-1.5 w-1.5 rounded-full", liveOnly ? "animate-pulse bg-red-500" : "bg-muted-foreground/50")} />
            Live only {liveCount > 0 ? `(${liveCount})` : ""}
          </button>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search customer, region, id…"
              className="h-8 w-44 rounded-md border bg-background pl-8 pr-2 text-xs outline-none focus:border-primary/50 sm:w-56"
            />
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] uppercase tracking-wide text-muted-foreground">Severity</span>
        {["all", "low", "medium", "high"].map((s) => (
          <button
            key={s}
            onClick={() => setSeverity(s)}
            className={cn(
              "cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium capitalize transition-colors",
              severity === s ? "border-primary/40 bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted"
            )}
          >
            {s}
          </button>
        ))}
        <span className="ml-auto text-xs text-muted-foreground">
          <b>{filtered.length}</b> {filtered.length === 1 ? "event" : "events"} · {fmtCurrency(totalCost)} impact
        </span>
      </div>

      {/* journal */}
      {loading ? (
        <LoadingChart height={320} label="Replaying the event journal…" />
      ) : days.length === 0 ? (
        <EmptyChart height={260} label="No events match — try clearing a filter." />
      ) : (
        <div className="relative">
          {/* spine */}
          <div className="pointer-events-none absolute bottom-0 left-[21px] top-0 w-px bg-gradient-to-b from-border via-border to-transparent" />
          <div className="space-y-6">
            {days.map((day) => (
              <div key={day.date}>
                <DayHeader day={day} cost={day.events.reduce((s, e) => s + (costById[e.id] || 0), 0)} />
                <div className="space-y-2.5">
                  {day.events.map((e) => (
                    <JournalCard key={e.id} event={e} cost={costById[e.id] || 0} onSelect={onSelect} />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

function TypePill({ label, active, count, color, icon: Icon, onClick }: { label: string; active: boolean; count: number; color?: string; icon?: LucideIcon; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "cursor-pointer inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
        active ? "border-primary/40 bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted"
      )}
    >
      {Icon ? (
        <span className="inline-flex h-4 w-4 items-center justify-center rounded" style={{ background: color + "22", color }}>
          <Icon className="h-3 w-3" />
        </span>
      ) : null}
      <span>{label}</span>
      <span className={cn("text-[10px]", active ? "text-primary/70" : "text-muted-foreground/70")}>{count}</span>
    </button>
  );
}

function DayHeader({ day, cost }: { day: DayGroup; cost: number }) {
  return (
    <div className="relative mb-2 flex items-center gap-3">
      <span
        className={cn(
          "absolute left-[21px] h-2.5 w-2.5 -translate-x-1/2 rounded-full border-2",
          day.isToday ? "border-red-500 bg-red-500/30 animate-pulse" : "border-border bg-card"
        )}
      />
      <span className="pl-8 text-sm font-semibold">
        {day.isToday ? (
          <span className="inline-flex items-center gap-2">
            Today
            <span className="text-[10px] font-normal text-muted-foreground">{day.label.replace(/^[^,]+,\s*/, "")}</span>
          </span>
        ) : (
          day.label
        )}
      </span>
      <Badge variant="outline">{day.events.length}</Badge>
      {cost > 0 ? <span className="text-xs text-muted-foreground">{fmtCurrency(cost)} impact</span> : null}
    </div>
  );
}

function JournalCard({ event, cost, onSelect }: { event: EventItem; cost: number; onSelect: (e: EventItem) => void }) {
  const accent = TYPE_COLOR[event.type] || "#64748b";
  const Icon = TYPE_ICON[event.type] || Zap;
  const active = event.status === "active";
  const when = whenBar(event);

  return (
    <div className="relative pl-10">
      <span
        className={cn("absolute left-[21px] top-6 h-3 w-3 -translate-x-1/2 rounded-full border-2", active ? "border-red-500 bg-red-500 animate-pulse" : "border-background")}
        style={!active ? { background: accent } : undefined}
      />
      <button
        onClick={() => onSelect(event)}
        className={cn(
          "group relative cursor-pointer w-full rounded-xl border bg-card text-left transition-all hover:-translate-y-0.5 hover:shadow-md",
          active ? "border-red-400/40" : "hover:border-primary/40"
        )}
      >
        {/* type rail */}
        <span className="absolute left-0.5 top-3 bottom-3 w-1 rounded-full" style={{ background: accent }} />

        <div className="pl-5 pr-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-md" style={{ background: accent + "1c", color: accent }}>
              <Icon className="h-4 w-4" />
            </span>
            <span className="text-sm font-semibold">{event.customer}</span>
            <Badge variant="outline" style={{ color: accent, borderColor: accent + "44", background: accent + "0f" }}>
              {TYPE_LABEL[event.type] || event.type}
            </Badge>
            <span className="ml-auto flex items-center gap-1.5">
              {active ? <LiveChip /> : null}
              <Badge variant={SEVERITY[event.severity || "low"]?.cls}>{SEVERITY[event.severity || "low"]?.label}</Badge>
              <Badge variant={STATUS[event.status]?.cls}>{STATUS[event.status]?.label || event.status}</Badge>
            </span>
          </div>

          {/* when bar */}
          <div className="mt-2.5">
            <div className="relative h-1.5 overflow-hidden rounded-full bg-muted">
              <div
                className="absolute h-full rounded-full"
                style={{ left: `${when.startPct}%`, width: `${when.widthPct}%`, background: accent, opacity: active ? 0.95 : 0.7 }}
              />
              {when.isToday ? (
                <span
                  className="absolute top-1/2 h-3.5 w-0.5 -translate-y-1/2 rounded bg-red-500"
                  style={{ left: `${when.nowPct}%` }}
                  title="now"
                />
              ) : null}
            </div>
            <div className="mt-1 flex justify-between text-[10px] text-muted-foreground">
              <span>{fmtDateTime(event.startedAt)}</span>
              <span>{event.endedAt ? fmtDateTime(event.endedAt) : active ? "still running" : "—"}</span>
            </div>
          </div>

          <p className="mt-2 line-clamp-1 text-xs text-muted-foreground">{event.description || event.summary}</p>

          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <MapPin className="h-3 w-3" /> {event.region}
            </span>
            <span className="inline-flex items-center gap-1">
              <Clock3 className="h-3 w-3" /> {event.durationMin != null ? fmtDurationMin(event.durationMin) : "ongoing"}
            </span>
            {event.traffic?.hasData ? (
              <span
                className="inline-flex items-center gap-1.5 font-mono"
                title={`${fmtNumber(event.traffic.totalRequests)} requests in event window: ${fmtNumber(event.traffic.readRequests)} READ (get*) / ${fmtNumber(event.traffic.writeRequests)} WRITE (non-get) across ${event.traffic.customers} customer(s)`}
              >
                <span className="text-sky-600">READ {fmtCompact(event.traffic.readRequests)}</span>
                <span className="text-muted-foreground/60">|</span>
                <span className="text-amber-600">WRITE {fmtCompact(event.traffic.writeRequests)}</span>
              </span>
            ) : null}
            <span className="inline-flex items-center gap-1 font-semibold" style={{ color: cost > 0 ? accent : undefined }}>
              <DollarSign className="h-3 w-3" /> {cost > 0 ? fmtCurrency(cost) : "—"}
            </span>
          </div>
        </div>
      </button>
    </div>
  );
}

function LiveChip() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-red-500/10 px-2 py-0.5 text-[10px] font-semibold text-red-600">
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" /> LIVE
    </span>
  );
}

// Map an event onto the 24h "when" bar of its calendar day.
function whenBar(e: EventItem): { startPct: number; widthPct: number; isToday: boolean; nowPct: number } {
  const start = new Date(e.startedAt);
  const end = e.endedAt ? new Date(e.endedAt) : new Date();
  const dayStart = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 0, 0, 0);
  const dayEnd = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1, 0, 0, 0);
  const dayMs = 86400000;

  const clamp = (t: Date) => Math.min(dayEnd.getTime(), Math.max(dayStart.getTime(), t.getTime()));
  const s = clamp(start);
  const en = clamp(end);
  const startPct = ((s - dayStart.getTime()) / dayMs) * 100;
  const widthPct = Math.max(1, ((en - s) / dayMs) * 100);

  const now = new Date();
  const nowPct = Math.min(100, Math.max(0, ((now.getTime() - dayStart.getTime()) / dayMs) * 100));
  const todayKey = now.toLocaleDateString("en-CA");
  const isToday = start.toLocaleDateString("en-CA") === todayKey;

  return { startPct, widthPct, isToday, nowPct };
}
