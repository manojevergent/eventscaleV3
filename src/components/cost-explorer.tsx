"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Maximize2, MousePointer2, RotateCcw, ZoomOut } from "lucide-react";
import { AwsServiceIcon, resolveAwsService } from "@/components/aws-service-icon";
import { cn } from "@/lib/utils";
import { fmtCompact, fmtCurrency, fmtCurrencyCompact, fmtDateTime } from "@/lib/format";

// ---------------------------------------------------------------------------
// Cost Explorer — drag-to-zoom per-hour cost graph.
//
// Interactions:
//   • Drag left→right on the main chart to select a range and zoom into it.
//   • Drag the brush window (bottom strip) to pan; drag the edge handles to
//     resize; click the strip background to jump.
//   • Zoom-out / reset buttons + double-click reset.
//   • Hover shows the exact cost for the bucket under the cursor.
//
// Data comes from /api/events/cost/explorer?from=ISO&to=ISO with adaptive
// buckets (hour → day) chosen by the server based on the visible window.
// ---------------------------------------------------------------------------

interface Point {
  time: string;
  cost: number;
  events: number;
}
interface ExplorerEvent {
  eventId: string;
  customer: string;
  type: string;
  severity: string;
  region: string;
  asset: string;
  startedAt: string;
  endedAt: string | null;
  incrementalCost: number;
  predicted: number;
  confidence: number;
}
interface ServiceRow {
  service: string;
  cost: number;
  sharePct: number;
}
interface ExplorerCalendarEvent {
  eventId: string;
  customer: string;
  summary: string;
  region: string;
  startedAt: string;
  endedAt: string | null;
  expectedTraffic: number;
}
interface ExplorerPayload {
  from: string;
  to: string;
  bucket: "hour" | "6hour" | "12hour" | "day";
  bucketMs: number;
  series: Point[];
  byService: ServiceRow[];
  byRegion: ServiceRow[];
  byCustomer?: ServiceRow[];
  customerFilter?: string;
  customers?: string[];
  events: ExplorerEvent[];
  calendarEvents?: ExplorerCalendarEvent[];
  summary: {
    total: number;
    avgPerHour: number;
    peakTime: string;
    peakCost: number;
    events: number;
    bucketLabel: string;
  };
}

const PRESETS = [
  { label: "24h", ms: 24 * 3600000 },
  { label: "7d", ms: 7 * 86400000 },
  { label: "30d", ms: 30 * 86400000 },
  { label: "90d", ms: 90 * 86400000 },
];

const SEVERITY_COLOR: Record<string, string> = {
  high: "#dc2626",
  medium: "#f59e0b",
  low: "#10b981",
};

const M = { top: 18, right: 12, bottom: 26, left: 54 };
const BRUSH_H = 44;

export function CostExplorer({ onSelectEvent }: { onSelectEvent?: (eventId: string) => void } = {}) {
  const now = useRef(Date.now()).current;
  const [full] = useState<{ from: number; to: number }>({ from: now - 90 * 86400000, to: now });
  const [view, setView] = useState<{ from: number; to: number }>({ from: now - 30 * 86400000, to: now });
  const [data, setData] = useState<ExplorerPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hover, setHover] = useState<Point | null>(null);

  const [customer, setCustomer] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  const load = useCallback(async (from: number, to: number, customerName = "") => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setLoading(true);
    setError(null);
    setHover(null);
    try {
      const q = new URLSearchParams({
        from: new Date(from).toISOString(),
        to: new Date(to).toISOString(),
      });
      if (customerName) q.set("customer", customerName);
      const res = await fetch("/api/events/cost/explorer?" + q.toString(), { cache: "no-store", signal: ctrl.signal });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to load cost explorer");
      if (!ctrl.signal.aborted) setData(json);
    } catch (err) {
      if ((err as Error)?.name === "AbortError") return;
      if (!ctrl.signal.aborted) setError(String(err));
    } finally {
      if (abortRef.current === ctrl) setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(view.from, view.to, customer);
  }, [view, customer, load]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const customerOptions = useMemo(() => {
    const list = new Set<string>();
    for (const c of data?.customers || []) if (c) list.add(c);
    if (customer) list.add(customer);
    return Array.from(list);
  }, [data?.customers, customer]);

  const clampView = useCallback(
    (from: number, to: number) => {
      const span = Math.max(3600000, to - from);
      const f = Math.max(full.from, Math.min(full.to - span, from));
      setView({ from: f, to: f + span });
    },
    [full]
  );

  const applyPreset = (ms: number) => {
    const to = now;
    clampView(to - ms, to);
  };

  const zoomOut = () => {
    const span = view.to - view.from;
    const nextSpan = Math.min(full.to - full.from, Math.round(span * 1.6));
    const center = (view.from + view.to) / 2;
    clampView(center - nextSpan / 2, center + nextSpan / 2);
  };

  const resetView = () => setView({ ...full });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {PRESETS.map((p) => {
            const active = Math.round(view.to - view.from) === p.ms && view.to === now;
            return (
              <button
                key={p.label}
                onClick={() => applyPreset(p.ms)}
                className={cn(
                  "cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
                  active ? "border-primary/40 bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted"
                )}
              >
                {p.label}
              </button>
            );
          })}
          <button
            onClick={zoomOut}
            disabled={loading}
            className="cursor-pointer inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted disabled:opacity-50"
          >
            <ZoomOut className="h-3.5 w-3.5" /> Zoom out
          </button>
          <button
            onClick={resetView}
            disabled={loading}
            className="cursor-pointer inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted disabled:opacity-50"
          >
            <RotateCcw className="h-3.5 w-3.5" /> Reset
          </button>
          <select
            value={customer}
            onChange={(e) => setCustomer(e.target.value)}
            className="h-7 rounded-md border bg-background px-2 text-xs"
            aria-label="Filter by customer"
          >
            <option value="">All customers (total spend)</option>
            {customerOptions.map((c) => (
              <option key={c} value={c}>
                {c === "Unmapped" ? "Unmapped (unallocated)" : c}
              </option>
            ))}
          </select>
          {loading && <span className="text-[10px] text-muted-foreground animate-pulse">Updating…</span>}
        </div>
        <p className="text-xs text-muted-foreground">
          <MousePointer2 className="mr-1 inline h-3.5 w-3.5" />
          Drag on the chart to zoom · double-click to reset
        </p>
      </div>

      {error ? (
        <p className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>
      ) : null}

      {data ? (
        <div className="relative">
          <ExplorerChart
            key={`${customer || "all"}|${view.from}|${view.to}`}
            data={data}
            view={view}
            full={full}
            hover={hover}
            onHover={setHover}
            onZoom={clampView}
            onSelectEvent={onSelectEvent}
          />
          {loading && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-lg bg-background/50 backdrop-blur-[1px]">
              <span className="rounded-md border bg-card px-3 py-1.5 text-xs font-medium shadow-sm">
                Updating cost for {customer || "all customers"}…
              </span>
            </div>
          )}
        </div>
      ) : loading ? (
        <div className="flex h-[360px] items-center justify-center rounded-lg border bg-card text-sm text-muted-foreground">
          Loading cost ledger…
        </div>
      ) : null}

      {data ? <ExplorerFooter data={data} hover={hover} /> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Chart internals
// ---------------------------------------------------------------------------

interface ChartProps {
  data: ExplorerPayload;
  view: { from: number; to: number };
  full: { from: number; to: number };
  hover: Point | null;
  onHover: (p: Point | null) => void;
  onZoom: (from: number, to: number) => void;
  onSelectEvent?: (eventId: string) => void;
}

function ExplorerChart({ data, view, full, hover, onHover, onZoom, onSelectEvent }: ChartProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 900, h: 320 });
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null);
  const dragRef = useRef<{ x0: number; moving: boolean } | null>(null);
  const brushRef = useRef<{ mode: "pan" | "resize-l" | "resize-r" | "jump"; x0: number; from0: number; to0: number } | null>(null);

  useEffect(() => {
    const measure = () => {
      if (!wrapRef.current) return;
      const rect = wrapRef.current.getBoundingClientRect();
      setSize({ w: rect.width || 900, h: 320 });
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (wrapRef.current) ro.observe(wrapRef.current);
    return () => ro.disconnect();
  }, []);

  const plotW = size.w - M.left - M.right;
  const plotH = size.h - M.top - M.bottom - BRUSH_H;

  const vFrom = view.from;
  const vTo = view.to;
  const vSpan = Math.max(1, vTo - vFrom);

  const x = useCallback((ms: number) => M.left + ((ms - vFrom) / vSpan) * plotW, [vFrom, vSpan, plotW]);
  const maxCost = useMemo(() => Math.max(1, ...data.series.map((p) => p.cost)) * 1.08, [data.series]);
  const y = useCallback((cost: number) => M.top + plotH - (cost / maxCost) * plotH, [maxCost, plotH]);
  const barW = Math.max(1.5, Math.min(30, plotW / Math.max(1, data.series.length) - 1));
  const timeFromX = useCallback((px: number) => vFrom + (Math.max(0, Math.min(plotW, px - M.left)) / plotW) * vSpan, [vFrom, vSpan, plotW]);

  // ---- Brush geometry (full-range view) ----
  const fFrom = full.from;
  const fTo = full.to;
  const fSpan = Math.max(1, fTo - fFrom);
  const brushX = useCallback((ms: number) => M.left + ((ms - fFrom) / fSpan) * plotW, [fFrom, fSpan, plotW]);
  const brushMax = Math.max(1, ...data.series.map((p) => p.cost)) || maxCost;
  const brushBottom = M.top + plotH + BRUSH_H;
  const brushY = useCallback((cost: number) => brushBottom - (cost / brushMax) * (BRUSH_H - 6), [brushMax, brushBottom]);
  const winL = brushX(Math.max(fFrom, vFrom));
  const winR = brushX(Math.min(fTo, vTo));

  const viewLabel = useMemo(() => {
    const f = new Date(vFrom);
    const t = new Date(vTo);
    if (t.getTime() - f.getTime() <= 48 * 3600000) {
      return (
        f.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) +
        " – " +
        t.toLocaleString("en-US", { hour: "2-digit", minute: "2-digit" })
      );
    }
    return (
      f.toLocaleDateString("en-US", { month: "short", day: "numeric" }) +
      " – " +
      t.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
    );
  }, [vFrom, vTo]);

  const ticks = useMemo(() => {
    const n = 6;
    const out: Array<{ ms: number; label: string }> = [];
    const hourMode = vSpan <= 48 * 3600000;
    for (let i = 0; i <= n; i++) {
      const t = vFrom + (vSpan * i) / n;
      const d = new Date(t);
      out.push({
        ms: t,
        label: hourMode
          ? d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit" })
          : d.toLocaleDateString("en-US", { month: "short", day: "numeric" }),
      });
    }
    return out;
  }, [vFrom, vSpan]);

  const yTicks = useMemo(() => {
    const n = 4;
    const out: Array<{ v: number }> = [];
    for (let i = 0; i <= n; i++) out.push({ v: (maxCost / n) * i });
    return out;
  }, [maxCost]);

  // ---- Main chart drag-select ----
  const [sel, setSel] = useState<{ from: number; to: number } | null>(null);

  const onMainMouseDown = (e: React.MouseEvent) => {
    dragRef.current = { x0: e.nativeEvent.offsetX, moving: false };
    setSel(null);
    onHover(null);
    setHoverPos(null);
  };
  const onMainMouseMove = (e: React.MouseEvent) => {
    const px = e.nativeEvent.offsetX;
    if (dragRef.current) {
      dragRef.current.moving = true;
      const lo = Math.min(dragRef.current.x0, px);
      const hi = Math.max(dragRef.current.x0, px);
      if (hi - lo > 4) setSel({ from: timeFromX(lo), to: timeFromX(hi) });
    } else {
      const p = data.series.find((pt) => {
        const ptMs = new Date(pt.time).getTime();
        return Math.abs(x(ptMs) - px) <= Math.max(barW / 2, 3);
      });
      onHover(p || null);
      setHoverPos(p ? { x: px, y: e.nativeEvent.offsetY } : null);
    }
  };
  const onMainMouseUp = () => {
    if (dragRef.current?.moving && sel) {
      onZoom(sel.from, sel.to);
    }
    dragRef.current = null;
    setSel(null);
  };
  const onMainMouseLeave = () => {
    if (dragRef.current) {
      dragRef.current = null;
      setSel(null);
    }
  };
  const clearHover = () => {
    dragRef.current = null;
    setSel(null);
    onHover(null);
    setHoverPos(null);
  };

  const hoverStartMs = hover ? new Date(hover.time).getTime() : 0;
  const hoverEndMs = hoverStartMs + data.bucketMs;
  const hoveredEvents = hover
    ? data.events.filter((ev) => {
        const s = new Date(ev.startedAt).getTime();
        const e = ev.endedAt ? new Date(ev.endedAt).getTime() : Date.now();
        return s < hoverEndMs && e > hoverStartMs;
      })
    : [];
  const hoveredCalendarEvents = hover
    ? (data.calendarEvents || []).filter((ev) => {
        const s = new Date(ev.startedAt).getTime();
        const e = ev.endedAt ? new Date(ev.endedAt).getTime() : s + 3600000;
        return s < hoverEndMs && e > hoverStartMs;
      })
    : [];
  const hoveredEventCount = hoveredEvents.length + hoveredCalendarEvents.length;
  const tooltipWidth = 288;
  const tooltipLeft = hoverPos ? Math.min(Math.max(8, hoverPos.x + 14), Math.max(8, size.w - tooltipWidth - 8)) : 8;
  const tooltipTop = hoverPos ? (hoverPos.y > size.h * 0.55 ? Math.max(8, hoverPos.y - 190) : Math.min(size.h - 120, hoverPos.y + 14)) : 8;

  // ---- Brush handlers ----
  const onBrushMouseDown = (e: React.MouseEvent) => {
    const px = e.nativeEvent.offsetX;
    const nearL = Math.abs(px - winL) < 8;
    const nearR = Math.abs(px - winR) < 8;
    const inWin = px >= winL && px <= winR;
    brushRef.current = {
      mode: nearL ? "resize-l" : nearR ? "resize-r" : inWin ? "pan" : "jump",
      x0: px,
      from0: vFrom,
      to0: vTo,
    };
  };
  const onBrushMouseMove = (e: React.MouseEvent) => {
    if (!brushRef.current) return;
    const d = brushRef.current;
    const px = e.nativeEvent.offsetX;
    const msPerPx = fSpan / plotW;
    const dx = (px - d.x0) * msPerPx;
    const span = d.to0 - d.from0;
    let from = d.from0;
    let to = d.to0;
    if (d.mode === "pan") {
      from = Math.max(fFrom, Math.min(fTo - span, d.from0 + dx));
      to = from + span;
    } else if (d.mode === "resize-l") {
      from = Math.max(fFrom, Math.min(d.to0 - 3600000, d.from0 + dx));
    } else if (d.mode === "resize-r") {
      to = Math.min(fTo, Math.max(d.from0 + 3600000, d.to0 + dx));
    } else {
      const targetMs = fFrom + ((px - M.left) / plotW) * fSpan;
      from = Math.max(fFrom, Math.min(fTo - span, targetMs - span / 2));
      to = from + span;
    }
    onZoom(from, to);
  };
  const onBrushMouseUp = () => {
    brushRef.current = null;
  };

  return (
    <div className="rounded-lg border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-2">
        <p className="text-sm font-semibold">
          {viewLabel}
          {data.customerFilter ? ` · ${data.customerFilter === "Unmapped" ? "Unmapped" : data.customerFilter}` : " · All customers"}
        </p>
        <p className="text-xs text-muted-foreground">
          {data.summary.bucketLabel} · {data.series.length} buckets
        </p>
      </div>

      <div className="px-2 pt-2">
        <div ref={wrapRef} className="relative cursor-crosshair select-none" onMouseLeave={clearHover}>
          <svg
            width={size.w}
            height={size.h}
            className="block"
            onMouseDown={onMainMouseDown}
            onMouseMove={onMainMouseMove}
            onMouseUp={onMainMouseUp}
            onDoubleClick={() => onZoom(fFrom, fTo)}
          >
            {/* y grid */}
            {yTicks.map((t, i) => (
              <g key={i}>
                <line x1={M.left} x2={M.left + plotW} y1={y(t.v)} y2={y(t.v)} stroke="hsl(var(--border) / 0.6)" strokeDasharray="3 3" />
                <text x={M.left - 6} y={y(t.v) + 3} textAnchor="end" fontSize={10} fill="hsl(var(--muted-foreground))">
                  {fmtCurrencyCompact(t.v)}
                </text>
              </g>
            ))}
            <text x={M.left} y={M.top - 6} fontSize={10} fill="hsl(var(--muted-foreground))">
              cost
            </text>

            {/* x tick labels */}
            {ticks.map((t, i) => (
              <text key={i} x={x(t.ms)} y={M.top + plotH + 12} textAnchor="middle" fontSize={10} fill="hsl(var(--muted-foreground))">
                {t.label}
              </text>
            ))}

            {/* cost bars */}
            {data.series.map((p, i) => {
              const ms = new Date(p.time).getTime();
              const bx = x(ms);
              const by = y(p.cost);
              const h = Math.max(1, plotH - (by - M.top));
              const inSel = sel ? ms >= sel.from && ms < sel.to : false;
              return (
                <rect
                  key={i}
                  x={bx - barW / 2}
                  y={by}
                  width={barW}
                  height={h}
                  rx={1.5}
                  fill={inSel ? "#2563eb" : "hsl(var(--primary) / 0.8)"}
                  opacity={inSel ? 0.95 : 0.7}
                />
              );
            })}

            {/* hover crosshair */}
            {hover ? (
              <g>
                <line x1={x(new Date(hover.time).getTime())} x2={x(new Date(hover.time).getTime())} y1={M.top} y2={M.top + plotH} stroke="hsl(var(--muted-foreground))" strokeDasharray="3 3" />
                <circle cx={x(new Date(hover.time).getTime())} cy={y(hover.cost)} r={4} fill="#2563eb" stroke="#fff" strokeWidth={1.5} />
              </g>
            ) : null}

            {/* drag selection rect */}
            {sel ? (
              <rect
                x={x(sel.from)}
                y={M.top}
                width={Math.max(2, x(sel.to) - x(sel.from))}
                height={plotH}
                fill="hsl(221 83% 53% / 0.18)"
                stroke="#2563eb"
                strokeWidth={1}
                strokeDasharray="4 3"
              />
            ) : null}

            {/* event overlays */}
            {data.events.map((ev) => {
              const s = new Date(ev.startedAt).getTime();
              if (s < vFrom || s > vTo) return null;
              const ex = x(s);
              const color = SEVERITY_COLOR[ev.severity] || "#64748b";
              return (
                <g key={ev.eventId}>
                  <line x1={ex} x2={ex} y1={M.top} y2={M.top + plotH} stroke={color} strokeWidth={1} strokeDasharray="2 4" opacity={0.7} />
                  <rect x={ex - 3.5} y={M.top - 9} width={7} height={7} fill={color} transform={`rotate(45 ${ex} ${M.top - 5.5})`}>
                    <title>
                      {ev.customer} · {ev.type} · {fmtCurrency(ev.incrementalCost)}
                    </title>
                  </rect>
                </g>
              );
            })}

            {/* ---- brush strip ---- */}
            <g
              onMouseDown={onBrushMouseDown}
              onMouseMove={onBrushMouseMove}
              onMouseUp={onBrushMouseUp}
              onMouseLeave={onBrushMouseUp}
            >
              <line x1={M.left} x2={M.left + plotW} y1={brushBottom} y2={brushBottom} stroke="hsl(var(--border))" strokeWidth={2} />
              {data.series.map((p, i) => {
                const ms = new Date(p.time).getTime();
                if (ms < fFrom || ms > fTo) return null;
                const bx = brushX(ms);
                const by = brushY(p.cost);
                const h = Math.max(1, brushBottom - by);
                return <rect key={i} x={bx - 0.75} y={by} width={1.5} height={h} fill="hsl(var(--primary) / 0.55)" />;
              })}
              <rect x={winL} y={brushBottom - (BRUSH_H - 6)} width={Math.max(6, winR - winL)} height={BRUSH_H - 6} fill="hsl(221 83% 53% / 0.22)" stroke="#2563eb" strokeWidth={1.5} />
              <rect x={winL - 3} y={brushBottom - (BRUSH_H - 6)} width={6} height={BRUSH_H - 6} fill="#2563eb" style={{ cursor: "ew-resize" }} />
              <rect x={winR - 3} y={brushBottom - (BRUSH_H - 6)} width={6} height={BRUSH_H - 6} fill="#2563eb" style={{ cursor: "ew-resize" }} />
              <text x={winL + 4} y={brushBottom - 8} fontSize={9} fill="hsl(var(--muted-foreground))">
                {fmtDateShort(vFrom)}
              </text>
              <text x={winR - 4} y={brushBottom - 8} fontSize={9} fill="hsl(var(--muted-foreground))" textAnchor="end">
                {fmtDateShort(vTo)}
              </text>
            </g>
          </svg>
          {hover && hoverPos ? (
            <div
              className="pointer-events-auto absolute z-20 rounded-lg border bg-card/95 p-3 text-xs shadow-xl backdrop-blur-md"
              style={{ left: tooltipLeft, top: tooltipTop, width: tooltipWidth }}
              onMouseEnter={() => onHover(hover)}
            >
              <div className="flex items-center justify-between gap-2 border-b pb-1.5">
                <span className="font-semibold text-foreground">{fmtBucketTime(hover.time, data.bucket)}</span>
                <span className="font-mono font-semibold text-foreground">{fmtCurrency(hover.cost)}</span>
              </div>
              {hoveredEventCount > 0 ? (
                <div className="mt-2 space-y-1.5">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Events on this {data.bucket === "day" ? "day" : "bucket"} ({hoveredEventCount})
                  </p>
                  <div className="max-h-44 space-y-1 overflow-y-auto pr-1">
                    {hoveredEvents.map((ev) => (
                      <button
                        key={ev.eventId}
                        type="button"
                        onClick={() => onSelectEvent?.(ev.eventId)}
                        disabled={!onSelectEvent}
                        className="flex w-full items-start gap-2 rounded-md border bg-background/70 p-1.5 text-left transition-colors hover:bg-muted disabled:cursor-default"
                      >
                        <span className="mt-1 flex shrink-0 items-center gap-1">
                          <span
                            className="h-2 w-2 rounded-full"
                            style={{ background: SEVERITY_COLOR[ev.severity] || "#64748b" }}
                          />
                          {resolveAwsService(ev.asset) ? <AwsServiceIcon service={ev.asset} size={14} /> : null}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium text-foreground">
                            {ev.customer} · {ev.type.replace(/-/g, " ")}
                          </span>
                          <span className="block truncate text-[10px] text-muted-foreground">
                            {fmtDateTime(ev.startedAt)}
                            {ev.endedAt ? ` – ${fmtDateTime(ev.endedAt)}` : ""}
                          </span>
                        </span>
                        <span className="shrink-0 font-mono text-[10px] font-semibold text-foreground">
                          {fmtCurrency(ev.incrementalCost)}
                        </span>
                      </button>
                    ))}
                    {hoveredCalendarEvents.map((ev) => (
                      <a
                        key={`cal-${ev.eventId}`}
                        href="/dashboard/planned-events"
                        className="flex w-full items-start gap-2 rounded-md border bg-background/70 p-1.5 text-left transition-colors hover:bg-muted"
                      >
                        <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-primary" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium text-foreground">
                            {ev.customer} · {ev.summary}
                          </span>
                          <span className="block truncate text-[10px] text-muted-foreground">
                            Planned · {fmtDateTime(ev.startedAt)}
                            {ev.endedAt ? ` – ${fmtDateTime(ev.endedAt)}` : ""}
                          </span>
                        </span>
                        {ev.expectedTraffic > 0 ? (
                          <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                            {fmtCompact(ev.expectedTraffic)}/min
                          </span>
                        ) : null}
                      </a>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="mt-2 text-[11px] text-muted-foreground">No linked events in this bucket.</p>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function fmtDateShort(ms: number): string {
  const d = new Date(ms);
  if (Date.now() - ms <= 48 * 3600000) {
    return d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function fmtBucketTime(time: string, bucket: ExplorerPayload["bucket"]): string {
  if (bucket === "day") {
    return new Date(time).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) + " (UTC day)";
  }
  return fmtDateTime(time);
}

function ExplorerFooter({ data, hover }: { data: ExplorerPayload; hover: Point | null }) {
  const s = data.summary;
  const spanHours = Math.max(
    1,
    (new Date(data.to.replace(" ", "T") + "Z").getTime() - new Date(data.from.replace(" ", "T") + "Z").getTime()) / 3600000
  );
  const days = Math.max(1, spanHours / 24);
  const avgPerDay = s.total / days;
  const bucketUnit = s.bucketLabel.replace(/^per\s+/i, "");
  return (
    <div className="space-y-3">
      <div className="grid gap-3 grid-cols-2 sm:grid-cols-3 lg:grid-cols-6">
        <FooterStat label="Total cost" value={fmtCurrencyCompact(s.total)} sub={`sum of ${data.series.length} ${bucketUnit} buckets`} />
        <FooterStat label="Avg / hour" value={fmtCurrencyCompact(s.avgPerHour)} sub="total ÷ hours in window" />
        <FooterStat label="Avg / day" value={fmtCurrencyCompact(avgPerDay)} sub={`total ÷ ${days.toFixed(1)} days`} />
        <FooterStat
          label="Peak bucket"
          value={fmtCurrencyCompact(hover?.cost ?? s.peakCost)}
          sub={hover ? fmtBucketTime(hover.time, data.bucket) : "peak " + fmtBucketTime(s.peakTime, data.bucket)}
        />
        <FooterStat
          label="Overlapping events"
          value={String(s.events + (data.calendarEvents?.length || 0))}
          sub={`${s.events} detected · ${data.calendarEvents?.length || 0} calendar`}
        />
        <FooterStat label="Hovered" value={hover ? fmtCurrency(hover.cost) : "—"} sub={hover ? fmtBucketTime(hover.time, data.bucket) : "hover a bar"} />
      </div>
      {(data.byService || []).length ? (
        <div className="rounded-lg border p-3">
          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Spend by service</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {data.byService.slice(0, 10).map((s) => (
              <span key={s.service} className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs">
                <AwsServiceIcon service={s.service} size={15} />
                <span className="font-medium">{s.service}</span>
                <span className="text-muted-foreground">
                  {fmtCurrencyCompact(s.cost)} · {s.sharePct}%
                </span>
              </span>
            ))}
          </div>
        </div>
      ) : null}
      {(data.byCustomer || []).length ? (
        <div className="rounded-lg border p-3">
          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Spend by mapped customer</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {(data.byCustomer || []).map((c) => (
              <span key={c.service} className="rounded-md border px-2 py-1 text-xs">
                <span className="font-medium">{c.service}</span>{" "}
                <span className="text-muted-foreground">
                  {fmtCurrencyCompact(c.cost)} · {c.sharePct}%
                </span>
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function FooterStat({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded-lg border p-3">
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="mt-0.5 truncate text-sm font-semibold">{value}</p>
      <p className="truncate text-[11px] text-muted-foreground">{sub}</p>
    </div>
  );
}

export function CostExplorerHeader() {
  return (
    <div className="flex items-center gap-2">
      <Maximize2 className="h-4 w-4 text-primary" /> Cost Explorer
    </div>
  );
}
