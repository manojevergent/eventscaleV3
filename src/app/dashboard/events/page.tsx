"use client";

import { useEffect, useMemo, useState } from "react";
import { ResponsiveContainer, Treemap } from "recharts";
import {
  Activity,
  CalendarClock,
  Clock3,
  Crosshair,
  DollarSign,
  Flame,
  Gauge,
  Rocket,
  TrendingUp,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MetricCard } from "@/components/metric-card";
import { AwsServiceIcon, resolveAwsService } from "@/components/aws-service-icon";
import { BarsChart, LoadingChart } from "@/components/charts";
import { EventTimeline } from "@/components/event-timeline";
import { TrafficSplitPanel } from "@/components/traffic-split-panel";
import { fmtCurrency, fmtCurrencyCompact, fmtDateTime, fmtDurationMin } from "@/lib/format";
import type { EventTrafficSplit, EventTrafficSummary } from "@/lib/traffic-split";
import { cn } from "@/lib/utils";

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

interface EventCostRow extends EventItem {
  asset: string;
  costImpact: number;
  hours: number;
  hourly: Array<{ hour: string; cost: number }>;
}

interface TreeNode {
  name: string;
  value?: number;
  events?: number;
  children?: TreeNode[];
}

interface CostBreakdown {
  total: number;
  avgImpact: number;
  intensityPerMin: number;
  byRegion: Array<{ key: string; cost: number; events: number }>;
  byCustomer: Array<{ key: string; cost: number; events: number }>;
  byAsset: Array<{ key: string; cost: number; events: number }>;
  byHour: Array<{ hour: string; cost: number; events: number }>;
  hourOfDay: Array<{ hour: number; cost: number; events: number }>;
  heatmap: Array<{ date: string; hour: number; cost: number; events: number }>;
  tree: TreeNode;
  events: EventCostRow[];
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

type Focus = { type: "asset" | "hour" | "none"; label: string; match: (e: EventCostRow) => boolean };

export default function EventsPage() {
  const [events, setEvents] = useState<EventItem[]>([]);
  const [costById, setCostById] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<EventItem | null>(null);
  const [cost, setCost] = useState<CostBreakdown | null>(null);
  const [trafficSplit, setTrafficSplit] = useState<EventTrafficSplit | null>(null);
  const [trafficLoading, setTrafficLoading] = useState(false);
  const [trafficError, setTrafficError] = useState<string | null>(null);

  useEffect(() => {
    if (!selected?.id) {
      setTrafficSplit(null);
      setTrafficError(null);
      setTrafficLoading(false);
      return;
    }
    let cancelled = false;
    setTrafficLoading(true);
    setTrafficError(null);
    setTrafficSplit(null);
    fetch(`/api/events/traffic-split?eventId=${encodeURIComponent(selected.id)}`)
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.ok) throw new Error(json.error || "Failed to load API traffic split");
        return json.split as EventTrafficSplit;
      })
      .then((split) => {
        if (!cancelled) setTrafficSplit(split);
      })
      .catch((err) => {
        if (!cancelled) setTrafficError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setTrafficLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selected]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [eventsRes, costRes] = await Promise.all([fetch("/api/events"), fetch("/api/events/cost")]);
      const eventsJson = await eventsRes.json();
      const costJson = await costRes.json();
      if (cancelled) return;
      setEvents(eventsJson.events || []);
      setCost(costJson);
      const map: Record<string, number> = {};
      for (const e of costJson.events || []) map[e.id] = e.costImpact;
      setCostById(map);
      setLoading(false);
    })().catch(() => setLoading(false));
    return () => {
      cancelled = true;
    };
  }, []);

  const related = useMemo(() => {
    if (!selected) return [];
    return events
      .filter((e) => e.id !== selected.id && (e.region === selected.region || e.type === selected.type || e.customer === selected.customer))
      .slice(0, 4);
  }, [selected, events]);

  const selectedAsset = useMemo(
    () => (selected ? cost?.events.find((e) => e.id === selected.id)?.asset || "" : ""),
    [selected, cost]
  );

  const active = events.filter((e) => e.status === "active").length;
  const highSeverity = events.filter((e) => e.severity === "high").length;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold tracking-tight">Events</h1>
        <p className="text-sm text-muted-foreground">
          A live journal of every detected event — filter by type or severity, click a card to inspect, or drill the cost breakdown.
        </p>
      </div>

      <div className="grid gap-4 grid-cols-2 xl:grid-cols-5">
        <MetricCard title="Total events" value={String(events.length)} delta={null} sub="in view" icon={CalendarClock} iconClass="bg-blue-500/10 text-blue-600" />
        <MetricCard title="Active now" value={String(active)} delta={null} sub="in flight" icon={Activity} iconClass="bg-red-500/10 text-red-600" />
        <MetricCard title="High severity" value={String(highSeverity)} delta={null} sub="needs attention" icon={TriangleAlert} iconClass="bg-amber-500/10 text-amber-600" />
        <MetricCard title="Event cost" value={fmtCurrencyCompact(cost?.total || 0)} delta={null} sub="attributed impact" icon={DollarSign} iconClass="bg-violet-500/10 text-violet-600" />
        <MetricCard title="Cost intensity" value={cost ? "$" + cost.intensityPerMin.toFixed(2) + "/min" : "—"} delta={null} sub={cost ? `${cost.avgImpact}/event avg` : ""} icon={Flame} iconClass="bg-emerald-500/10 text-emerald-600" />
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2">
            <Activity className="h-5 w-5 text-primary" /> Event journal
          </CardTitle>
          <CardDescription>Grouped by day down the spine — active events pulse. Click any card for the full debrief.</CardDescription>
        </CardHeader>
        <CardContent>
          <EventTimeline events={events} costById={costById} loading={loading} onSelect={setSelected} />
        </CardContent>
      </Card>

      <EventCostExplorer cost={cost} openDetail={setSelected} />

      <Dialog open={!!selected} onOpenChange={(open) => !open && setSelected(null)}>
        <DialogContent className="max-w-4xl max-h-[85vh] overflow-y-auto">
          {selected ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  {(() => {
                    const Icon = TYPE_ICON[selected.type] || Activity;
                    return (
                      <span className="flex h-7 w-7 items-center justify-center rounded-md bg-primary/10 text-primary">
                        <Icon className="h-4 w-4" />
                      </span>
                    );
                  })()}
                  {TYPE_LABEL[selected.type] || selected.type} — {selected.customer}
                  <Badge variant={STATUS[selected.status]?.cls}>{STATUS[selected.status]?.label || selected.status}</Badge>
                </DialogTitle>
                <DialogDescription>
                  {selected.id} · {selected.region}
                  {selectedAsset ? (
                    <>
                      {" · "}
                      <span className="inline-flex items-center gap-1 align-middle">
                        <AwsServiceIcon service={selectedAsset} size={13} />
                        {selectedAsset}
                      </span>
                    </>
                  ) : null}
                </DialogDescription>
              </DialogHeader>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <DetailStat label="Severity" value={<Badge variant={SEVERITY[selected.severity || "low"]?.cls}>{SEVERITY[selected.severity || "low"]?.label}</Badge>} />
                <DetailStat label="Impact" value={selected.impact || "—"} />
                <DetailStat label="Region" value={selected.region} />
                <DetailStat label="Customer" value={selected.customer} />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <DetailStat label="Started" value={fmtDateTime(selected.startedAt)} />
                <DetailStat label="Ended" value={selected.endedAt ? fmtDateTime(selected.endedAt) : selected.status === "active" ? "Still running" : "—"} />
              </div>

              <TrafficSplitPanel
                split={trafficSplit}
                loading={trafficLoading}
                error={trafficError}
                highlightCustomer={selected.customer}
              />

              <div className="rounded-md border p-4">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <Clock3 className="h-4 w-4 text-muted-foreground" />
                  Duration
                  <span className="ml-auto text-base font-bold">{selected.durationMin != null ? fmtDurationMin(selected.durationMin) : "ongoing"}</span>
                </div>
                <p className="mt-2 text-sm text-muted-foreground">{selected.description || selected.summary}</p>
              </div>

              {related.length > 0 ? (
                <div>
                  <p className="mb-2 text-sm font-medium">Related events</p>
                  <div className="space-y-2">
                    {related.map((e) => (
                      <button
                        key={e.id}
                        onClick={() => setSelected(e)}
                        className="cursor-pointer flex w-full items-center justify-between rounded-md border px-3 py-2 text-left transition-colors hover:bg-muted/50"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">
                            {TYPE_LABEL[e.type] || e.type} — {e.customer}
                          </p>
                          <p className="text-xs text-muted-foreground">{e.region} · {fmtDateTime(e.startedAt)}</p>
                        </div>
                        <Badge variant={STATUS[e.status]?.cls}>{STATUS[e.status]?.label || e.status}</Badge>
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Event cost intelligence: region -> customer -> asset treemap drill-down,
// day x hour heatmap, hour-of-day profile and a cascading breakdown table.
// ---------------------------------------------------------------------------

const DRILL_COLORS = ["#2563eb", "#7c3aed", "#d97706", "#0891b2"];
const DRILL_LABELS: Record<string, string> = { "0": "Region", "1": "Customer", "2": "Asset" };

function EventCostExplorer({ cost, openDetail }: { cost: CostBreakdown | null; openDetail: (e: EventItem) => void }) {
  const [path, setPath] = useState<TreeNode[]>([]);
  const [focus, setFocus] = useState<Focus>({ type: "none", label: "", match: () => true });
  const [dimension, setDimension] = useState("region");

  const current = useMemo(() => {
    if (path.length === 0) return cost?.tree.children || [];
    const leaf = path[path.length - 1];
    return leaf.children || [];
  }, [path, cost]);

  const maxValue = useMemo(() => {
    let m = 0;
    const walk = (nodes: TreeNode[]) => nodes.forEach((n) => (m = Math.max(m, n.value || 0)) && n.children && walk(n.children));
    walk(current);
    return m || 1;
  }, [current]);

  function drillInto(node: TreeNode) {
    if (node.children && node.children.length) {
      setPath((p) => [...p, node]);
      setFocus({ type: "none", label: "", match: () => true });
    } else if (node.value != null) {
      setFocus({ type: "asset", label: node.name, match: (e) => e.asset === node.name });
    }
  }

  function jumpTo(index: number) {
    setPath((p) => p.slice(0, index));
  }

  const heat = useMemo(() => buildHeatmap(cost?.heatmap || []), [cost]);
  const maxHeat = useMemo(() => Math.max(0.01, ...heat.cells.map((c) => c.cost)), [heat]);

  const focusedEvents = useMemo(() => {
    if (!cost) return [];
    if (focus.type === "none") return cost.events;
    return cost.events.filter(focus.match);
  }, [cost, focus]);

  const drillRows = useMemo(() => {
    if (!cost) return [];
    if (dimension === "region") return cost.byRegion;
    if (dimension === "customer") return cost.byCustomer;
    if (dimension === "asset") return cost.byAsset;
    return cost.hourOfDay.map((h) => ({ key: h.hour + ":00", cost: h.cost, events: h.events }));
  }, [cost, dimension]);

  const dimensionLabel = DRILL_LABELS[String(path.length)] || "Total";

  if (!cost) {
    return (
      <Card>
        <CardContent>
          <LoadingChart height={200} label="Loading event cost intelligence…" />
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2">
            <DollarSign className="h-4 w-4 text-primary" /> Event cost drill-down
          </CardTitle>
          <CardDescription>
            Each event carries an attributed $ impact. Click a region → customer → asset to zoom; click a leaf to filter the
            event list below.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Breadcrumb path={path} onJump={jumpTo} onReset={() => { setPath([]); setFocus({ type: "none", label: "", match: () => true }); }} />
            <span className="ml-auto text-xs text-muted-foreground">
              showing <b>{dimensionLabel}</b> · {current.length} {current.length === 1 ? "node" : "nodes"}
            </span>
          </div>

          <ResponsiveContainer width="100%" height={280}>
            <Treemap
              data={current}
              dataKey="value"
              nameKey="name"
              aspectRatio={4 / 3}
              stroke="#fff"
              onClick={(node) => node && drillInto(node)}
              content={<TreemapCell maxValue={maxValue} />}
            />
          </ResponsiveContainer>
          <p className="text-xs text-muted-foreground">
            Treemap area = attributed cost. Larger cells mean higher event-driven spend.
          </p>
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle>Cost by hour of day</CardTitle>
            <CardDescription>Where event cost concentrates across the day</CardDescription>
          </CardHeader>
          <CardContent>
            <BarsChart data={cost.hourOfDay.map((h) => ({ hour: h.hour + ":00", value: h.cost }))} xKey="hour" yKey="value" name="Event cost" height={220} format={fmtCurrencyCompact} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle>Day × hour heatmap</CardTitle>
            <CardDescription>Event cost intensity — click a cell to see its events</CardDescription>
          </CardHeader>
          <CardContent>
            <Heatmap heat={heat} max={maxHeat} selected={focus} onSelect={setFocus} />
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex flex-col gap-3 space-y-0 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle>Cost breakdown</CardTitle>
            <CardDescription>{focus.type !== "none" ? `Filtered to ${focus.label}` : "Cascading event cost by dimension"}</CardDescription>
          </div>
          <div className="flex items-center gap-1.5">
            {["region", "customer", "asset", "hour"].map((d) => (
              <button
                key={d}
                onClick={() => setDimension(d)}
                className={cn(
                  "cursor-pointer rounded-md border px-3 py-1.5 text-xs font-medium capitalize transition-colors",
                  dimension === d ? "border-primary/40 bg-primary/10 text-primary" : "text-muted-foreground"
                )}
              >
                {d}
              </button>
            ))}
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-2 font-medium">{dimension === "hour" ? "Hour" : dimension === "asset" ? "Asset" : dimension === "customer" ? "Customer" : "Region"}</th>
                <th className="px-4 py-2 text-right font-medium">Cost</th>
                <th className="px-4 py-2 text-right font-medium">Events</th>
                <th className="px-4 py-2 text-right font-medium">Share</th>
                <th className="px-4 py-2 text-right font-medium">Avg impact</th>
              </tr>
            </thead>
            <tbody>
              {drillRows.map((r) => (
                <tr key={r.key} className="border-b hover:bg-muted/40">
                  <td className="px-4 py-2 font-medium">
                    <span className="inline-flex items-center gap-1.5">
                      {dimension === "asset" ? <AwsServiceIcon service={r.key} size={15} /> : null}
                      {r.key}
                    </span>
                  </td>
                  <td className="px-4 py-2 text-right font-semibold">{fmtCurrency(r.cost)}</td>
                  <td className="px-4 py-2 text-right text-muted-foreground">{r.events}</td>
                  <td className="px-4 py-2 text-right text-muted-foreground">{cost.total ? Math.round((r.cost / cost.total) * 100) : 0}%</td>
                  <td className="px-4 py-2 text-right text-muted-foreground">{fmtCurrency(r.cost / Math.max(1, r.events))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2">
            <Gauge className="h-4 w-4 text-primary" /> Events in focus
          </CardTitle>
          <CardDescription>
            {focus.type === "none" ? "All events with attributed cost" : `${focus.label} — ${focusedEvents.length} events`}
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                  <th className="px-4 py-2 font-medium">Event</th>
                  <th className="px-4 py-2 font-medium">Type</th>
                  <th className="px-4 py-2 font-medium">Asset</th>
                  <th className="px-4 py-2 font-medium">Region</th>
                  <th className="px-4 py-2 text-right font-medium">Cost</th>
                  <th className="px-4 py-2 text-right font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {focusedEvents.map((e) => (
                  <tr key={e.id} onClick={() => openDetail(e)} className="cursor-pointer border-b hover:bg-muted/40">
                    <td className="px-4 py-2 font-medium">{e.customer}</td>
                    <td className="px-4 py-2"><Badge variant="outline">{TYPE_LABEL[e.type] || e.type}</Badge></td>
                    <td className="px-4 py-2 text-muted-foreground">
                      <span className="inline-flex items-center gap-1.5">
                        <AwsServiceIcon service={e.asset} size={14} />
                        {e.asset}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-muted-foreground">{e.region}</td>
                    <td className="px-4 py-2 text-right font-semibold">{fmtCurrency(e.costImpact)}</td>
                    <td className="px-4 py-2 text-right"><Badge variant={STATUS[e.status]?.cls}>{STATUS[e.status]?.label || e.status}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {focusedEvents.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">No events in this bucket.</p>
            ) : null}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function Breadcrumb({ path, onJump, onReset }: { path: TreeNode[]; onJump: (i: number) => void; onReset: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1">
      <button onClick={onReset} className={cn("cursor-pointer rounded-md px-2 py-1 font-medium", path.length === 0 ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted")}>
        All events
      </button>
      {path.map((n, i) => (
        <span key={n.name} className="flex items-center gap-1">
          <span className="text-muted-foreground">/</span>
          <button
            onClick={() => onJump(i + 1)}
            className={cn(
              "cursor-pointer inline-flex items-center gap-1.5 rounded-md px-2 py-1 font-medium",
              i === path.length - 1 ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted"
            )}
          >
            {resolveAwsService(n.name) ? <AwsServiceIcon service={n.name} size={15} /> : null}
            {n.name}
          </button>
        </span>
      ))}
    </div>
  );
}

interface TreemapCellProps {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  name?: string;
  value?: number;
  depth?: number;
  maxValue?: number;
  events?: number;
}

function TreemapCell(props: TreemapCellProps) {
  const { x, y, width, height, name, value, depth, maxValue } = props;
  if (width == null || height == null || width < 2 || height < 2) return null;
  const px = x ?? 0;
  const py = y ?? 0;
  const color = DRILL_COLORS[Math.min(depth ?? 0, DRILL_COLORS.length - 1)] || "#64748b";
  const opacity = 0.22 + 0.58 * Math.min(1, (value || 0) / (maxValue || 1));
  const hasIcon = Boolean(resolveAwsService(name));
  const showIcon = hasIcon && width > 88 && height > 32;
  const textX = px + (showIcon ? 25 : 6);
  return (
    <g>
      <rect x={px} y={py} width={width} height={height} fill={color} fillOpacity={opacity} className="cursor-pointer" />
      {showIcon ? <AwsServiceIcon service={name} size={14} x={px + 6} y={py + 6} variant="light" pointerEvents="none" /> : null}
      {width > 56 && height > 26 ? (
        <>
          <text x={textX} y={py + 15} fill="#fff" stroke="none" fontSize={11} fontWeight={700} className="pointer-events-none">
            {name}
          </text>
          <text x={textX} y={py + 30} fill="rgba(255,255,255,0.75)" stroke="none" fontSize={10} className="pointer-events-none">
            {value != null ? fmtCurrencyCompact(value) : ""}
            {props.events != null ? ` · ${props.events} evt` : ""}
          </text>
        </>
      ) : null}
    </g>
  );
}

function Heatmap({ heat, max, selected, onSelect }: { heat: HeatmapData; max: number; selected: Focus; onSelect: (f: Focus) => void }) {
  return (
    <div className="space-y-2">
      <div className="flex gap-1">
        <div className="w-8" />
        {heat.days.map((d) => (
          <div key={d} className="flex-1 text-center text-[10px] text-muted-foreground">
            {new Date(d).toLocaleDateString("en-US", { weekday: "narrow" })}
          </div>
        ))}
      </div>
      {heat.hours.map((hour) => (
        <div key={hour} className="flex items-center gap-1">
          <div className="w-8 text-right text-[10px] text-muted-foreground">{hour}:00</div>
          {heat.days.map((d) => {
            const cell = heat.cells.find((c) => c.date === d && c.hour === hour);
            const cost = cell?.cost || 0;
            const alpha = cost > 0 ? 0.15 + 0.85 * Math.min(1, cost / max) : 0.06;
            const active = selected.type === "hour" && selected.label === `${d} ${hour}:00`;
            return (
              <button
                key={d}
                title={cost > 0 ? `${d} ${hour}:00 — ${fmtCurrency(cost)} (${cell?.events ?? 0} events)` : `${d} ${hour}:00 — no cost`}
                onClick={() =>
                  onSelect(
                    cost > 0
                      ? { type: "hour", label: `${d} ${hour}:00`, match: (e) => e.hourly.some((h) => new Date(h.hour).toISOString().slice(0, 13) === `${d}T${String(hour).padStart(2, "0")}`) }
                      : { type: "none", label: "", match: () => true }
                  )
                }
                className={cn(
                  "cursor-pointer h-4 flex-1 rounded-[1px] transition-transform hover:scale-125",
                  active && "ring-1 ring-foreground"
                )}
                style={{ background: `rgba(220,38,38,${alpha})` }}
              />
            );
          })}
        </div>
      ))}
      <div className="flex items-center gap-2 pt-1 text-[10px] text-muted-foreground">
        <span>low</span>
        <span className="h-2 w-24 rounded-sm" style={{ background: "linear-gradient(90deg, rgba(220,38,38,0.1), rgba(220,38,38,1))" }} />
        <span>high</span>
        <span className="ml-auto">click a cell to filter</span>
      </div>
    </div>
  );
}

interface HeatmapData {
  days: string[];
  hours: number[];
  cells: Array<{ date: string; hour: number; cost: number; events: number }>;
}

function buildHeatmap(heatmap: Array<{ date: string; hour: number; cost: number; events: number }>): HeatmapData {
  const days = Array.from(new Set(heatmap.map((h) => h.date))).sort();
  const hours = Array.from({ length: 24 }, (_, i) => i);
  return { days: days.slice(-7), hours, cells: heatmap };
}

function DetailStat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-md border p-3">
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</p>
      <div className="mt-0.5 truncate text-sm font-semibold">{value}</div>
    </div>
  );
}
