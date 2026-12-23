"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ComposedChart, Area, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, ReferenceLine, CartesianGrid, Treemap } from "recharts";
import { Activity, ArrowUp, CornerUpLeft, Network, TrendingUp } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { AwsServiceIcon, ProviderIcon, resolveAwsService } from "@/components/aws-service-icon";
import { EmptyChart, LoadingChart } from "@/components/charts";
import { fmtCurrency, fmtCurrencyCompact, fmtDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

// ---------------------------------------------------------------------------
// Infrastructure cost drill-down.
//
// Walks Provider → Account → Region → Service → Asset through the real hourly
// cost ledger. The treemap shows the current level's cost shares; clicking a
// node with children drills down, clicking a leaf (asset) focuses it. The
// linked chart shows the scope's daily spend + 14d forecast, and highlights the
// focused asset's own series. Attribution narratives explain which detected
// events drove the cost.
//
//   • click node  → drill in (or focus an asset)
//   • ←/→ arrows  → move selection   Enter → drill   Backspace → up   Esc → reset
//   • deep-links via #drill=provider:aws,region:us-east-1&days=30
// ---------------------------------------------------------------------------

const LEVELS = ["provider", "account", "region", "service", "asset"] as const;
type Level = (typeof LEVELS)[number];
const LEVEL_LABEL: Record<Level, string> = {
  provider: "Provider",
  account: "Account",
  region: "Region",
  service: "Service",
  asset: "Asset",
};

const PALETTE = ["#2563eb", "#7c3aed", "#0891b2", "#059669", "#d97706", "#dc2626", "#64748b", "#db2777"];
const DAY_OPTS = [7, 30, 90];
const SEVERITY_COLOR: Record<string, string> = { high: "#dc2626", medium: "#f59e0b", low: "#10b981" };

interface Crumb {
  level: Level;
  key: string;
  name: string;
}
interface Node {
  key: string;
  name: string;
  provider: string;
  providerLabel: string;
  accountId: string;
  accountName: string;
  region: string;
  service: string;
  resourceId: string;
  resourceType: string;
  cost: number;
  cost7d: number;
  cost24h: number;
  sharePct: number;
  trendPct: number;
  forecast30d: number;
  events: number;
  eventCost: number;
  utilization: number;
  hasChildren: boolean;
  series: Array<{ date: string; cost: number }>;
}
interface SeriesPoint {
  date: string;
  cost: number;
  forecast?: number | null;
}
interface Anomaly {
  eventId: string;
  customer: string;
  type: string;
  severity: string;
  region: string;
  asset: string;
  startedAt: string;
  incrementalCost: number;
  sharePct: number;
  narrative: string;
}
interface Payload {
  level: Level;
  days: number;
  crumb: Crumb[];
  scope: string;
  nodes: Node[];
  total: number;
  series: SeriesPoint[];
  anomalies: Anomaly[];
  summary: {
    total: number;
    cost7d: number;
    cost24h: number;
    avgDaily: number;
    trendPct: number;
    peakDate: string;
    peakCost: number;
    topName: string;
    topShare: number;
    forecast30d: number;
  };
}

export function CostDrilldown() {
  // Initialise from the deep-link hash (client only).
  const [crumbs, setCrumbs] = useState<Crumb[]>(() => {
    if (typeof window === "undefined") return [];
    const m = window.location.hash.match(/drill=([^&]+)/);
    if (!m) return [];
    return m[1]
      .split(",")
      .filter(Boolean)
      .map((part) => {
        const [lvl, ...rest] = part.split(":");
        return { level: lvl as Level, key: rest.join(":"), name: rest.join(":") };
      })
      .filter((p) => p.key);
  });
  const [days, setDays] = useState(() => {
    if (typeof window === "undefined") return 30;
    const d = window.location.hash.match(/days=(\d+)/);
    const v = d ? Number(d[1]) : 30;
    return DAY_OPTS.includes(v) ? v : 30;
  });
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [focusIdx, setFocusIdx] = useState(0);
  const keyRef = useRef<HTMLDivElement>(null);

  const level: Level = LEVELS[Math.min(crumbs.length, LEVELS.length - 1)];

  const load = useCallback(async (nextPath: Crumb[], nextDays: number) => {
    setLoading(true);
    setError(null);
    const pathParam = nextPath.map((c) => `${c.level}:${c.key}`).join(",");
    const q = new URLSearchParams({
      level: LEVELS[Math.min(nextPath.length, LEVELS.length - 1)],
      path: pathParam,
      days: String(nextDays),
    });
    try {
      const res = await fetch("/api/events/cost/drilldown?" + q.toString(), { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to load drill-down");
      setData(json);
      setSelectedKey(null);
      setFocusIdx(0);
    } catch (err) {
      setError(String(err));
      setData(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(crumbs, days);
  }, [crumbs, days, load]);

  // ---- keep deep-link hash in sync ----
  useEffect(() => {
    const pathParam = crumbs.map((c) => `${c.level}:${c.key}`).join(",");
    const hash = `drill=${pathParam}&days=${days}`;
    window.history.replaceState(null, "", `#${hash}`);
  }, [crumbs, days]);

  const nodes = useMemo(() => data?.nodes || [], [data]);
  const maxValue = useMemo(() => Math.max(1, ...nodes.map((n) => n.cost)), [nodes]);
  const colored = useMemo(() => nodes.map((n, i) => ({ ...n, id: n.key, color: PALETTE[i % PALETTE.length] })), [nodes]);
  const selected = nodes.find((n) => n.key === selectedKey) || null;

  const chartData = useMemo(() => {
    const nodeSeries = selected ? new Map(selected.series.map((p) => [p.date, p.cost])) : null;
    return (data?.series || []).map((p) => ({
      date: p.date,
      cost: p.cost,
      forecast: p.forecast ?? null,
      node: nodeSeries ? nodeSeries.get(p.date) ?? null : null,
    }));
  }, [data, selected]);

  const drillInto = (node: Node) => {
    if (node.hasChildren) {
      const next = [...crumbs, { level, key: node.key, name: node.name }];
      setCrumbs(next);
      setSelectedKey(null);
    } else {
      setSelectedKey(node.key);
      keyRef.current?.focus();
    }
  };

  const goUp = () => {
    setCrumbs((c) => c.slice(0, -1));
    setSelectedKey(null);
  };
  const reset = () => {
    setCrumbs([]);
    setSelectedKey(null);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault();
      if (nodes.length) setFocusIdx((i) => (i + 1) % nodes.length);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault();
      if (nodes.length) setFocusIdx((i) => (i - 1 + nodes.length) % nodes.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const n = nodes[Math.min(focusIdx, nodes.length - 1)];
      if (n) drillInto(n);
    } else if (e.key === "Backspace") {
      e.preventDefault();
      goUp();
    } else if (e.key === "Escape") {
      e.preventDefault();
      reset();
    }
  };

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2">
          <Network className="h-4 w-4 text-primary" /> Infrastructure cost drill-down
        </CardTitle>
        <CardDescription>
          Interactive cost by asset and infrastructure component — click a tile to drill Provider → Account → Region → Service → Asset.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1.5">
            {DAY_OPTS.map((d) => (
              <button
                key={d}
                onClick={() => setDays(d)}
                className={cn(
                  "cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
                  days === d ? "border-primary/40 bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted"
                )}
              >
                {d}d
              </button>
            ))}
            <span className="ml-2 hidden text-xs text-muted-foreground sm:inline">window · {LEVEL_LABEL[level]}s</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={goUp}
              disabled={crumbs.length === 0}
              className="cursor-pointer inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted disabled:opacity-50"
            >
              <ArrowUp className="h-3.5 w-3.5" /> Up
            </button>
            <button
              onClick={reset}
              disabled={crumbs.length === 0}
              className="cursor-pointer inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted disabled:opacity-50"
            >
              <CornerUpLeft className="h-3.5 w-3.5" /> All providers
            </button>
            <span className="hidden text-[11px] text-muted-foreground lg:inline">←/→ move · Enter drill · Backspace up · Esc reset</span>
          </div>
        </div>

        {/* breadcrumbs */}
        <div className="flex flex-wrap items-center gap-1 text-sm">
          <button
            onClick={reset}
            className={cn(
              "cursor-pointer rounded-md px-2 py-1 font-medium",
              crumbs.length === 0 ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted"
            )}
          >
            All providers
          </button>
          {crumbs.map((c, i) => (
            <span key={c.level + c.key} className="flex items-center gap-1">
              <span className="text-muted-foreground">/</span>
              <button
                onClick={() => {
                  setCrumbs(crumbs.slice(0, i + 1));
                  setSelectedKey(null);
                }}
                className={cn(
                  "cursor-pointer inline-flex items-center gap-1.5 rounded-md px-2 py-1 font-medium",
                  i === crumbs.length - 1 ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted"
                )}
              >
                {c.level === "service" ? (
                  <AwsServiceIcon service={c.key} size={15} />
                ) : c.level === "provider" ? (
                  <ProviderIcon provider={c.key} size={15} />
                ) : null}
                {c.name}
              </button>
            </span>
          ))}
          <span className="ml-auto text-xs text-muted-foreground">
            showing <b>{nodes.length}</b> {nodes.length === 1 ? LEVEL_LABEL[level] : LEVEL_LABEL[level] + "s"}
          </span>
        </div>

        {error ? <p className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p> : null}

        {/* treemap */}
        <div
          ref={keyRef}
          tabIndex={0}
          onKeyDown={onKeyDown}
          className="rounded-lg border bg-card outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          {loading ? (
            <LoadingChart height={300} label="Drilling into the cost ledger…" />
          ) : colored.length ? (
            <ResponsiveContainer width="100%" height={300}>
              <Treemap
                data={colored}
                dataKey="cost"
                nameKey="name"
                aspectRatio={4 / 3}
                stroke="hsl(var(--card))"
                onClick={(node) => node && drillInto(node as unknown as Node)}
                content={<DrillCell selectedKey={selectedKey} maxValue={maxValue} level={level} />}
              />
            </ResponsiveContainer>
          ) : (
            <EmptyChart height={300} label="No cost in this scope yet — connect a provider and sync assets." />
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          Tile area = share of the {days}-day window. {selected ? `Focused: ${selected.name} — its series is highlighted below.` : "Select an asset (leaf) to focus its own series."}
        </p>

        {/* summary stats */}
        {data ? <SummaryStrip summary={data.summary} scope={data.scope} days={days} /> : null}

        <div className="grid gap-6 lg:grid-cols-2">
          <LinkedSeriesChart data={chartData} anomalies={data?.anomalies || []} focusedName={selected?.name} scope={data?.scope} />
          <AttributionCard anomalies={data?.anomalies || []} total={data?.total || 0} />
        </div>

        <NodeTable
          nodes={nodes}
          level={level}
          selectedKey={selectedKey}
          onSelect={(key) => setSelectedKey(key)}
          onDrill={drillInto}
        />
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Treemap cell
// ---------------------------------------------------------------------------

interface DrillCellProps {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  name?: string;
  cost?: number;
  color?: string;
  id?: string;
  hasChildren?: boolean;
  sharePct?: number;
  service?: string;
  provider?: string;
  level?: Level;
  selectedKey: string | null;
  maxValue: number;
}

function DrillCell(props: DrillCellProps) {
  const {
    x = 0,
    y = 0,
    width = 0,
    height = 0,
    name = "",
    cost = 0,
    color = "#2563eb",
    selectedKey,
    maxValue = 1,
    hasChildren = false,
    id = "",
    sharePct = 0,
    service = "",
    provider = "",
    level = "provider",
  } = props;
  if (width < 2 || height < 2) return null;
  const opacity = 0.3 + 0.6 * Math.min(1, (cost || 0) / maxValue);
  const selected = selectedKey === id;
  const showServiceIcon = (level === "service" || level === "asset") && Boolean(resolveAwsService(service || name));
  const showProviderIcon = level === "provider" && Boolean(provider);
  const showIcon = (showServiceIcon || showProviderIcon) && width > 96 && height > 36;
  const textX = x + (showIcon ? 26 : 7);
  return (
    <g>
      <rect
        x={x + 0.5}
        y={y + 0.5}
        width={Math.max(1, width - 1)}
        height={Math.max(1, height - 1)}
        rx={3}
        fill={color}
        fillOpacity={opacity}
        stroke={selected ? "#fff" : "none"}
        strokeWidth={selected ? 2 : 0}
        className="cursor-pointer"
      >
        <title>
          {name} · {fmtCurrency(cost)} · {sharePct}%{hasChildren ? " · click to drill" : " · click to focus"}
        </title>
      </rect>
      {showIcon ? (
        showServiceIcon ? (
          <AwsServiceIcon service={service || name} size={15} x={x + 6} y={y + 7} variant="light" pointerEvents="none" />
        ) : (
          <ProviderIcon provider={provider} size={15} x={x + 6} y={y + 7} variant="light" pointerEvents="none" />
        )
      ) : null}
      {width > 64 && height > 30 ? (
        <>
          <text x={textX} y={y + 15} fill="#fff" stroke="none" fontSize={11} fontWeight={700} className="pointer-events-none">
            {name}
          </text>
          <text x={textX} y={y + 29} fill="rgba(255,255,255,0.78)" stroke="none" fontSize={10} className="pointer-events-none">
            {fmtCurrencyCompact(cost)}
            {hasChildren ? " · ▸" : ""}
          </text>
        </>
      ) : null}
    </g>
  );
}

// ---------------------------------------------------------------------------
// Linked time series (scope + forecast + focused asset)
// ---------------------------------------------------------------------------

interface SeriesChartPoint {
  date: string;
  cost: number;
  forecast: number | null;
  node: number | null;
}

function LinkedSeriesChart({ data, anomalies, focusedName, scope }: { data: SeriesChartPoint[]; anomalies: Anomaly[]; focusedName?: string; scope?: string }) {
  if (!data.length) return <EmptyChart height={280} label="No series yet" />;
  return (
    <Card className="shadow-none">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <TrendingUp className="h-4 w-4 text-primary" /> Linked time series
        </CardTitle>
        <CardDescription>
          Daily cost for <b>{scope || "all providers"}</b>
          {focusedName ? ` · <b>${focusedName}</b> highlighted` : ""} — dashed line is the 14d forecast.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ResponsiveContainer width="100%" height={280}>
          <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id="drillCost" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#2563eb" stopOpacity={0.3} />
                <stop offset="100%" stopColor="#2563eb" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
            <XAxis dataKey="date" fontSize={10} tickLine={false} axisLine={false} minTickGap={28} />
            <YAxis fontSize={10} tickLine={false} axisLine={false} width={48} tickFormatter={(v) => fmtCurrencyCompact(v)} />
            <Tooltip
              formatter={(v: unknown, name: string) => {
                const label = name === "forecast" ? "Forecast" : name === "node" ? "Focused asset" : "Cost";
                return [fmtCurrency(Number(v) || 0), label];
              }}
            />
            {anomalies.map((a) => (
              <ReferenceLine
                key={a.eventId}
                x={a.startedAt.slice(0, 10)}
                stroke={SEVERITY_COLOR[a.severity] || "#64748b"}
                strokeDasharray="3 4"
                strokeWidth={1.5}
              />
            ))}
            <Area type="monotone" dataKey="cost" name="cost" stroke="#2563eb" strokeWidth={2} fill="url(#drillCost)" dot={false} />
            <Line type="monotone" dataKey="forecast" name="forecast" stroke="#7c3aed" strokeWidth={2} strokeDasharray="6 4" dot={false} />
            {focusedName ? (
              <Line type="monotone" dataKey="node" name="node" stroke="#059669" strokeWidth={2} dot={false} />
            ) : null}
          </ComposedChart>
        </ResponsiveContainer>
        <div className="flex flex-wrap gap-3 text-[11px] text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 rounded bg-[#2563eb]" /> scope daily cost
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 rounded bg-[#7c3aed]" style={{ backgroundImage: "repeating-linear-gradient(90deg,#7c3aed 0 3px,transparent 3px 5px)" }} /> forecast
          </span>
          {focusedName ? (
            <span className="flex items-center gap-1.5">
              <span className="h-0.5 w-4 rounded bg-[#059669]" /> {focusedName}
            </span>
          ) : null}
          {anomalies.length ? <span>▵ = detected event</span> : null}
        </div>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Anomaly attribution narratives
// ---------------------------------------------------------------------------

function AttributionCard({ anomalies, total }: { anomalies: Anomaly[]; total: number }) {
  return (
    <Card className="shadow-none">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Activity className="h-4 w-4 text-primary" /> Anomaly attribution
        </CardTitle>
        <CardDescription>Detected events mapped onto this scope — who spent the money and why</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2.5">
        {anomalies.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">No detected events attributed to this scope yet — run an anomaly scan first.</p>
        ) : (
          anomalies.map((a) => (
            <div key={a.eventId} className="rounded-md border p-3">
              <div className="flex items-center gap-2 text-xs">
                <Badge variant={a.severity === "high" ? "destructive" : a.severity === "medium" ? "default" : "secondary"}>
                  {a.severity}
                </Badge>
                <span className="font-medium">{a.customer}</span>
                <span className="text-muted-foreground">{a.type.replace("-", " ")}</span>
                <span className="ml-auto font-semibold">{fmtCurrency(a.incrementalCost)}</span>
              </div>
              <p className="mt-1.5 text-xs text-muted-foreground">{a.narrative}</p>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-amber-500" style={{ width: `${Math.min(100, a.sharePct)}%` }} />
              </div>
              <p className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                <span>{a.sharePct < 0.1 ? "<0.1" : a.sharePct.toFixed(1)}% of scope</span>
                <span>·</span>
                <span>{fmtDateTime(a.startedAt)}</span>
                <span>·</span>
                <span className="inline-flex items-center gap-1">
                  <AwsServiceIcon service={a.asset} size={13} />
                  {a.asset}
                </span>
              </p>
            </div>
          ))
        )}
        {total > 0 ? <p className="text-[11px] text-muted-foreground">Scope total for reference: {fmtCurrency(total)}</p> : null}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Node table + summary strip
// ---------------------------------------------------------------------------

function NodeTable({ nodes, level, selectedKey, onSelect, onDrill }: { nodes: Node[]; level: Level; selectedKey: string | null; onSelect: (k: string) => void; onDrill: (n: Node) => void }) {
  if (!nodes.length) return null;
  return (
    <Card className="shadow-none">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">{LEVEL_LABEL[level]} breakdown</CardTitle>
        <CardDescription>Click a row to focus · drill leaves open on nodes with children</CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        <div className="max-h-[340px] overflow-y-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-2 font-medium">{LEVEL_LABEL[level]}</th>
                <th className="px-4 py-2 text-right font-medium">Window</th>
                <th className="px-4 py-2 text-right font-medium">7d</th>
                <th className="px-4 py-2 text-right font-medium">Share</th>
                <th className="px-4 py-2 text-right font-medium">Trend</th>
                <th className="px-4 py-2 text-right font-medium">Events</th>
                <th className="px-4 py-2 text-right font-medium">Event cost</th>
                <th className="px-4 py-2 text-right font-medium">30d proj.</th>
              </tr>
            </thead>
            <tbody>
              {nodes.map((n) => (
                <tr
                  key={n.key}
                  onClick={() => onSelect(n.key)}
                  onDoubleClick={() => onDrill(n)}
                  className={cn("cursor-pointer border-b hover:bg-muted/40", selectedKey === n.key && "bg-primary/5")}
                >
                  <td className="px-4 py-2 font-medium">
                    <span className="inline-flex min-w-0 items-center gap-1.5">
                      {level === "provider" ? (
                        <ProviderIcon provider={n.provider || n.key} size={16} />
                      ) : level === "service" || level === "asset" ? (
                        <AwsServiceIcon service={n.service || n.name} size={17} />
                      ) : null}
                      <span className="truncate">{n.name}</span>
                      {level !== "provider" ? (
                        <span className="text-[11px] font-normal text-muted-foreground">{n.providerLabel}</span>
                      ) : null}
                      {n.hasChildren ? <span className="text-[11px] text-primary">▸</span> : null}
                    </span>
                  </td>
                  <td className="px-4 py-2 text-right font-semibold">{fmtCurrency(n.cost)}</td>
                  <td className="px-4 py-2 text-right text-muted-foreground">{fmtCurrencyCompact(n.cost7d)}</td>
                  <td className="px-4 py-2 text-right text-muted-foreground">{n.sharePct}%</td>
                  <td className="px-4 py-2 text-right">
                    <span className={n.trendPct > 5 ? "text-red-600" : n.trendPct < -5 ? "text-emerald-600" : "text-muted-foreground"}>
                      {n.trendPct > 0 ? "+" : ""}
                      {n.trendPct}%
                    </span>
                  </td>
                  <td className="px-4 py-2 text-right text-muted-foreground">{n.events || "—"}</td>
                  <td className="px-4 py-2 text-right">{n.eventCost ? fmtCurrency(n.eventCost) : "—"}</td>
                  <td className="px-4 py-2 text-right text-muted-foreground">{fmtCurrencyCompact(n.forecast30d)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

function SummaryStrip({ summary, scope, days }: { summary: Payload["summary"]; scope: string; days: number }) {
  const items: Array<{ label: string; value: string; sub: string }> = [
    { label: "Window cost", value: fmtCurrency(summary.total), sub: `${days}d · ${scope}` },
    { label: "7d / 24h", value: fmtCurrencyCompact(summary.cost7d) + " / " + fmtCurrencyCompact(summary.cost24h), sub: "recent spend" },
    { label: "Daily avg", value: fmtCurrencyCompact(summary.avgDaily), sub: "across window" },
    { label: "Trend", value: (summary.trendPct > 0 ? "+" : "") + summary.trendPct + "%", sub: "last 7d vs prior 7d" },
    { label: "Peak day", value: fmtCurrencyCompact(summary.peakCost), sub: summary.peakDate || "—" },
    { label: "Top", value: summary.topName, sub: summary.topShare + "% of scope", },
    { label: "30d forecast", value: fmtCurrencyCompact(summary.forecast30d), sub: "trend projection" },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7">
      {items.map((it) => (
        <div key={it.label} className="rounded-lg border p-3">
          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{it.label}</p>
          <p className="mt-0.5 truncate text-sm font-semibold">{it.value}</p>
          <p className="truncate text-[11px] text-muted-foreground">{it.sub}</p>
        </div>
      ))}
    </div>
  );
}
