"use client";

import { useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Inbox } from "lucide-react";
import { cn } from "@/lib/utils";
import { ThreeDimensionalBarChart } from "@/components/ui/3d-bars-chart";
import { AwsServiceIcon, ProviderIcon, resolveAwsService, resolveProvider } from "@/components/aws-service-icon";

export const CHART_COLORS = ["#2563eb", "#7c3aed", "#0891b2", "#059669", "#d97706", "#dc2626", "#64748b", "#db2777"];

interface ChartTooltipEntry {
  color?: string;
  fill?: string;
  name?: string | number;
  value?: number;
}

interface ChartTooltipProps {
  active?: boolean;
  payload?: ChartTooltipEntry[];
  label?: string | number;
  format?: (v: number) => string;
}

function ChartTooltip({ active, payload, label, format }: ChartTooltipProps) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border bg-background/95 px-3 py-2 text-xs shadow-md backdrop-blur">
      <p className="mb-1 font-medium text-muted-foreground">{label}</p>
      {payload.map((p, i) => {
        const name = String(p.name ?? "");
        const hasService = Boolean(resolveAwsService(name));
        const hasProvider = !hasService && Boolean(resolveProvider(name));
        return (
          <div key={i} className="flex items-center gap-2">
            {hasService ? (
              <AwsServiceIcon service={name} size={14} />
            ) : hasProvider ? (
              <ProviderIcon provider={name} size={14} />
            ) : (
              <span className="h-2 w-2 rounded-full" style={{ background: p.color || p.fill }} />
            )}
            <span className="text-muted-foreground">{p.name}:</span>
            <span className="font-semibold tabular-nums">{format ? format(p.value ?? 0) : p.value}</span>
          </div>
        );
      })}
    </div>
  );
}

function formatDateTick(value: string, xKey?: string): string {
  if (!value) return value;
  if (xKey === "hour") return value;
  const raw = String(value);
  // Hourly buckets carry a full ISO timestamp; show the hour so repeated days
  // on the axis remain distinguishable.
  if (raw.includes("T")) {
    const d = new Date(raw);
    if (!isNaN(d.getTime())) {
      return d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });
    }
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (!isNaN(d.getTime())) {
      return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    }
  }
  return raw.length > 14 ? raw.slice(5, 16) : raw;
}

const CHART_CURSOR = { stroke: "hsl(var(--muted-foreground) / 0.6)", strokeDasharray: "4 4" } as const;

function ChartLegendItem({ color, name, active, onClick }: { color: string; name: string; active: boolean; onClick: () => void }) {
  const hasService = Boolean(resolveAwsService(name));
  const hasProvider = !hasService && Boolean(resolveProvider(name));
  return (
    <button
      onClick={onClick}
      className={cn(
        "flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors hover:bg-muted",
        active ? "border-border text-foreground" : "border-border/40 text-muted-foreground/50 line-through"
      )}
    >
      <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: color, opacity: active ? 1 : 0.45 }} />
      {hasService ? (
        <AwsServiceIcon service={name} size={15} className={cn(!active && "opacity-50 grayscale")} />
      ) : hasProvider ? (
        <ProviderIcon provider={name} size={15} className={cn(!active && "opacity-50 grayscale")} />
      ) : null}
      {name}
    </button>
  );
}

function ChartLegend({ items, hidden, onToggle }: { items: Array<{ key: string; name: string; color: string }>; hidden: Set<string>; onToggle: (key: string) => void }) {
  return (
    <div className="mb-2 flex flex-wrap items-center gap-1.5">
      {items.map((it) => (
        <ChartLegendItem key={it.key} color={it.color} name={it.name} active={!hidden.has(it.key)} onClick={() => onToggle(it.key)} />
      ))}
    </div>
  );
}

export function LoadingChart({ height = 280, label }: { height?: number; label?: string }) {
  return (
    <div className="space-y-3" style={{ height }} aria-busy="true" aria-label={label || "Loading chart"}>
      <div className="skeleton h-40 w-full" />
      <div className="flex gap-3">
        <div className="skeleton h-3 w-1/3" />
        <div className="skeleton h-3 w-1/4" />
        <div className="skeleton h-3 w-1/5" />
      </div>
      <div className="skeleton h-2 w-1/2" />
    </div>
  );
}

export function EmptyChart({
  height = 280,
  label = "No data",
  description,
}: {
  height?: number;
  label?: string;
  description?: string;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 text-center" style={{ height }}>
      <span className="flex h-11 w-11 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <Inbox className="h-5 w-5" />
      </span>
      <p className="text-sm font-medium text-foreground">{label}</p>
      {description ? <p className="max-w-[260px] text-xs text-muted-foreground">{description}</p> : null}
    </div>
  );
}

interface TrendChartProps {
  data: Array<Record<string, unknown>>;
  height?: number;
  xKey?: string;
  lines: Array<{ key: string; name: string; color?: string; dashed?: boolean }>;
  format?: (v: number) => string;
  className?: string;
}

export function TrendChart({ data, height = 280, xKey = "time", lines, format, className }: TrendChartProps) {
  const [selected, setSelected] = useState<string | null>(null);
  if (!data?.length) return <EmptyChart height={height} />;
  const visible = selected ? lines.filter((l) => l.key === selected) : lines;
  const hidden = new Set(selected ? lines.filter((l) => l.key !== selected).map((l) => l.key) : []);
  return (
    <div className={className}>
      <ChartLegend
        items={lines.map((l) => ({ key: l.key, name: l.name, color: l.color || "#2563eb" }))}
        hidden={hidden}
        onToggle={(k) => setSelected((prev) => (prev === k ? null : k))}
      />
      <ResponsiveContainer width="100%" height={height}>
        <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <defs>
            {visible.map((l) => (
              <linearGradient key={l.key} id={`grad-${l.key}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={l.color || "#2563eb"} stopOpacity={0.25} />
                <stop offset="100%" stopColor={l.color || "#2563eb"} stopOpacity={0} />
              </linearGradient>
            ))}
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
          <XAxis dataKey={xKey} fontSize={11} tickLine={false} axisLine={false} minTickGap={28} tickFormatter={(v) => formatDateTick(v, xKey)} />
          <YAxis fontSize={11} tickLine={false} axisLine={false} width={52} />
          <Tooltip content={<ChartTooltip format={format} />} cursor={CHART_CURSOR} />
          {visible.map((l, i) => (
            <Area
              key={l.key}
              type="monotone"
              dataKey={l.key}
              name={l.name}
              stroke={l.color || CHART_COLORS[i % CHART_COLORS.length]}
              strokeWidth={2}
              strokeDasharray={l.dashed ? "6 4" : undefined}
              fill={`url(#grad-${l.key})`}
              dot={false}
              activeDot={{ r: 4, strokeWidth: 0 }}
              isAnimationActive
              animationDuration={600}
            />
          ))}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export function StackedBarChart({
  data,
  height = 280,
  xKey = "time",
  series,
  format,
  className,
}: {
  data: Array<Record<string, unknown>>;
  height?: number;
  xKey?: string;
  series: Array<{ key: string; name: string; color?: string }>;
  format?: (v: number) => string;
  className?: string;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  if (!data?.length) return <EmptyChart height={height} />;
  const visible = selected ? series.filter((s) => s.key === selected) : series;
  const hidden = new Set(selected ? series.filter((s) => s.key !== selected).map((s) => s.key) : []);
  return (
    <div className={className}>
      <ChartLegend
        items={series.map((s, i) => ({ key: s.key, name: s.name, color: s.color || CHART_COLORS[i % CHART_COLORS.length] }))}
        hidden={hidden}
        onToggle={(k) => setSelected((prev) => (prev === k ? null : k))}
      />
      <ResponsiveContainer width="100%" height={height}>
        <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
          <XAxis dataKey={xKey} fontSize={11} tickLine={false} axisLine={false} minTickGap={28} tickFormatter={(v) => formatDateTick(v, xKey)} />
          <YAxis fontSize={11} tickLine={false} axisLine={false} width={52} />
          <Tooltip content={<ChartTooltip format={format} />} cursor={CHART_CURSOR} />
          {visible.map((s, i) => (
            <Bar
              key={s.key}
              dataKey={s.key}
              name={s.name}
              stackId="total"
              fill={s.color || CHART_COLORS[i % CHART_COLORS.length]}
              maxBarSize={32}
              isAnimationActive
              animationDuration={500}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function LineChartCard({
  data,
  height = 280,
  xKey = "time",
  lines,
  format,
}: {
  data: Array<Record<string, unknown>>;
  height?: number;
  xKey?: string;
  lines: Array<{ key: string; name: string; color?: string }>;
  format?: (v: number) => string;
}) {
  if (!data?.length) return <EmptyChart height={height} />;
  return (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
        <XAxis dataKey={xKey} fontSize={11} tickLine={false} axisLine={false} minTickGap={28} tickFormatter={(v) => formatDateTick(v, xKey)} />
        <YAxis fontSize={11} tickLine={false} axisLine={false} width={52} />
        <Tooltip content={<ChartTooltip format={format} />} cursor={CHART_CURSOR} />
        {lines.map((l, i) => (
          <Line
            key={l.key}
            type="monotone"
            dataKey={l.key}
            name={l.name}
            stroke={l.color || CHART_COLORS[i % CHART_COLORS.length]}
            strokeWidth={2}
            dot={false}
            activeDot={{ r: 4, strokeWidth: 0 }}
            isAnimationActive
            animationDuration={600}
          />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}

export function BarsChart<T extends object>({
  data,
  xKey = "time",
  yKey = "value",
  name = "Value",
  format,
  height = 220,
}: {
  data: T[];
  xKey?: string;
  yKey?: string;
  name?: string;
  format?: (v: number) => string;
  height?: number;
}) {
  if (!data?.length) return <EmptyChart height={height} />;
  const mapped = data.map((item) => ({
    name: String((item as Record<string, unknown>)[xKey] ?? ""),
    value: Number((item as Record<string, unknown>)[yKey] ?? 0),
  }));
  return <ThreeDimensionalBarChart data={mapped} height={height} format={format} />;
}

export function DonutChart({
  data,
  valueKey = "value",
  nameKey = "name",
  height = 220,
  colors = CHART_COLORS,
  showLegend = true,
}: {
  data: Array<{ name: string; value: number }>;
  valueKey?: string;
  nameKey?: string;
  height?: number;
  colors?: string[];
  showLegend?: boolean;
}) {
  const total = (data || []).reduce((a, d) => a + Number(donutField(d, valueKey) || 0), 0);
  if (!data?.length || total === 0) return <EmptyChart height={height} label="No breakdown" />;
  return (
    <div className={showLegend ? "flex items-center gap-4" : "w-full"}>
      <ResponsiveContainer width={showLegend ? "55%" : "100%"} height={height}>
        <PieChart>
          <Pie data={data} dataKey={valueKey} nameKey={nameKey} innerRadius="58%" outerRadius="85%" paddingAngle={2} isAnimationActive animationDuration={600}>
            {data.map((_, i) => (
              <Cell key={i} fill={colors[i % colors.length]} />
            ))}
          </Pie>
          <Tooltip content={<ChartTooltip format={(v: number) => fmtPctNum(v, total)} />} />
        </PieChart>
      </ResponsiveContainer>
      {showLegend && (
        <div className="flex-1 space-y-1.5">
          {data.slice(0, 6).map((d, i) => {
            const name = String(donutField(d, nameKey) ?? "");
            const hasService = Boolean(resolveAwsService(name));
            const hasProvider = !hasService && Boolean(resolveProvider(name));
            return (
              <div key={i} className="flex items-center gap-2 text-xs">
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: colors[i % colors.length] }} />
                {hasService ? (
                  <AwsServiceIcon service={name} size={15} />
                ) : hasProvider ? (
                  <ProviderIcon provider={name} size={15} />
                ) : null}
                <span className="flex-1 truncate text-muted-foreground">{donutField(d, nameKey)}</span>
                <span className="font-medium tabular-nums">{total ? Math.round((Number(donutField(d, valueKey)) / total) * 100) : 0}%</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function Sparkline({ data, height = 36, color = "#2563eb" }: { data: number[]; height?: number; color?: string }) {
  if (!data?.length) return <div style={{ height }} />;
  const w = 96;
  const max = Math.max(...data);
  const min = Math.min(...data);
  const range = max - min || 1;
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * w},${height - ((v - min) / range) * (height - 4) - 2}`).join(" ");
  return (
    <svg width="100%" height={height} viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" className="block">
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.5" />
    </svg>
  );
}

function fmtPctNum(v: number, total: number): string {
  return total ? Math.round((v / total) * 100) + "%" : "0%";
}

function donutField(d: { name: string; value: number }, key: string): string | number | undefined {
  return (d as Record<string, string | number | undefined>)[key];
}

// ---- Cost heatmap: day-of-week x hour-of-day spend intensity ----
export function HeatmapChart({
  data,
  xKey = "hour",
  yKey = "dow",
  valueKey = "cost",
  height = 260,
  max = 1,
  format,
}: {
  data: Array<Record<string, unknown>>;
  xKey?: string;
  yKey?: string;
  valueKey?: string;
  height?: number;
  max?: number;
  format?: (v: number) => string;
}) {
  if (!data?.length) return <EmptyChart height={height} />;
  const dows = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const grid = dows.map((d) =>
    Array.from({ length: 24 }, (_, h) => {
      const cell = data.find((c) => c[yKey] === d && c[xKey] === String(h).padStart(2, "0") + ":00");
      return { dow: d, hour: h, value: cell ? Number(cell[valueKey]) || 0 : 0 };
    })
  );
  const cap = max || Math.max(...grid.flat().map((c) => c.value)) || 1;
  return (
    <div className="flex flex-col" style={{ height }}>
      <div className="flex">
        <div className="w-10 shrink-0" />
        <div className="grid flex-1" style={{ gridTemplateColumns: `repeat(24, minmax(0, 1fr))` }}>
          {Array.from({ length: 24 }, (_, h) => (
            <div key={h} className="text-center text-[9px] leading-4 text-muted-foreground">
              {h % 6 === 0 ? String(h).padStart(2, "0") + ":00" : ""}
            </div>
          ))}
        </div>
      </div>
      {grid.map((row, ri) => (
        <div key={ri} className="flex flex-1 items-stretch">
          <div className="w-10 shrink-0 text-[10px] text-muted-foreground">{row[0].dow}</div>
          <div className="grid flex-1 gap-px" style={{ gridTemplateColumns: `repeat(24, minmax(0, 1fr))` }}>
            {row.map((c, ci) => {
              const intensity = c.value / cap;
              const bg =
                c.value === 0
                  ? "hsl(var(--muted) / 0.4)"
                  : `rgba(37, 99, 235, ${0.12 + intensity * 0.88})`;
              return (
                <div
                  key={ci}
                  title={c.dow + " " + String(c.hour).padStart(2, "0") + ":00" + " · " + (format ? format(c.value) : c.value)}
                  style={{ background: bg }}
                  className="group relative rounded-[2px]"
                />
              );
            })}
          </div>
        </div>
      ))}
      <div className="flex w-full">
        <div className="w-10 shrink-0" />
        <div className="flex flex-1 items-center gap-1.5 justify-end pt-1.5 text-[9px] text-muted-foreground">
          <span>low</span>
          <div className="h-2 w-16 rounded-full" style={{ background: "linear-gradient(90deg, rgba(37,99,235,0.12), rgba(37,99,235,0.95))" }} />
          <span>high</span>
        </div>
      </div>
    </div>
  );
}

// ---- Waste quadrant: cost vs utilization scatter (idle / healthy / over) ----
export function ScatterQuadrant({
  data,
  costKey = "cost30d",
  utilKey = "utilization",
  nameKey = "name",
  height = 300,
  format,
}: {
  data: Array<Record<string, number | string | undefined>>;
  costKey?: string;
  utilKey?: string;
  nameKey?: string;
  height?: number;
  format?: (v: number) => string;
}) {
  if (!data?.length) return <EmptyChart height={height} />;
  const W = 100;
  const H = 100;
  const maxCost = Math.max(...data.map((d) => Number(d[costKey]) || 0)) || 1;
  const pts: Array<Record<string, number | string | undefined> & { x: number; y: number; band: string }> = data.map((d) => {
    const x = Math.min(97, Math.max(3, Number(d[utilKey]) || 0));
    const y = H - 4 - (Math.min(Number(d[costKey]) || 0, maxCost) / maxCost) * (H - 16);
    const u = Number(d[utilKey]) || 0;
    const band = u < 20 ? "idle" : u < 45 ? "watch" : "healthy";
    return { ...d, x, y, band };
  });
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-auto w-full" style={{ maxHeight: height }}>
        <rect x="0" y="0" width="20" height={H} fill="rgba(220,38,38,0.07)" />
        <rect x="20" y="0" width="25" height={H} fill="rgba(217,119,6,0.07)" />
        <rect x="45" y="0" width="55" height={H} fill="rgba(5,150,105,0.05)" />
        <line x1="20" y1="0" x2="20" y2={H} stroke="hsl(var(--border))" strokeDasharray="3 3" />
        <line x1="45" y1="0" x2="45" y2={H} stroke="hsl(var(--border))" strokeDasharray="3 3" />
        {pts.map((p, i) => (
          <circle
            key={i}
            cx={p.x}
            cy={p.y}
            r={Math.max(1.2, Math.min(6, (Number(p[costKey]) / maxCost) * 6))}
            fill={p.band === "idle" ? "#dc2626" : p.band === "watch" ? "#d97706" : "#059669"}
            opacity={0.75}
          >
            <title>
              {p[nameKey]} · {format ? format(Number(p[costKey])) : p[costKey]} · {p[utilKey]}%
            </title>
          </circle>
        ))}
      </svg>
      <div className="flex justify-between px-2 pt-1 text-[10px] text-muted-foreground">
        <span className="text-red-600">idle (&lt;20% util)</span>
        <span className="text-amber-600">watch (&lt;45%)</span>
        <span className="text-emerald-600">healthy</span>
      </div>
    </div>
  );
}

// ---- Waterfall: month-over-month cost drivers ----
export function WaterfallChart({
  data,
  format,
  height = 240,
}: {
  data: Array<{ label: string; value: number; kind: "start" | "delta" | "end"; deltaSign: "up" | "down" }>;
  format?: (v: number) => string;
  height?: number;
}) {
  if (!data?.length) return <EmptyChart height={height} />;
  let running = 0;
  const rows = data.map((b) => {
    if (b.kind === "start") running = b.value;
    else if (b.kind === "delta") running += b.deltaSign === "up" ? b.value : -b.value;
    const base = b.kind === "end" ? b.value : running - (b.kind === "delta" ? b.value : 0);
    const isStartOrEnd = b.kind !== "delta";
    return { ...b, base: isStartOrEnd ? 0 : Math.min(running, base), span: isStartOrEnd ? b.value : b.value };
  });
  const W = 600;
  const H = 220;
  const pad = 20;
  const maxV = Math.max(...rows.map((r) => r.base + r.span)) || 1;
  const bw = (W - pad * 2) / rows.length;
  const scale = (v: number) => (v / maxV) * (H - 60);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ height }}>
      <g fontFamily="inherit">
        {rows.map((r, i) => {
          const x = pad + i * bw + bw * 0.15;
          const h = scale(r.span);
          const y = H - 40 - (scale(r.base) + h);
          const color = r.kind === "start" ? "#2563eb" : r.kind === "end" ? "#7c3aed" : r.deltaSign === "up" ? "#dc2626" : "#059669";
          const hasIcon = Boolean(resolveAwsService(r.label));
          const cx = x + (bw * 0.7) / 2;
          return (
            <g key={i}>
              <rect
                x={x}
                y={y}
                width={bw * 0.7}
                height={Math.max(2, h)}
                fill={color}
                opacity={0.85}
                className="grow-x"
                style={{ animationDelay: i * 45 + "ms" }}
              >
                <title>{r.label + ": " + (format ? format(r.value) : r.value)}</title>
              </rect>
              <text x={cx} y={y - 4} textAnchor="middle" fontSize="10" fill={color}>
                {r.kind === "delta" ? (r.deltaSign === "up" ? "+" : "−") + (format ? format(r.value) : r.value) : format ? format(r.value) : r.value}
              </text>
              {hasIcon ? <AwsServiceIcon service={r.label} size={11} x={cx - 5.5} y={H - 32} /> : null}
              <text x={cx} y={hasIcon ? H - 7 : H - 24} textAnchor="middle" fontSize="9" fill="hsl(var(--muted-foreground))">
                {r.label.length > 12 ? r.label.slice(0, 11) + "…" : r.label}
              </text>
            </g>
          );
        })}
      </g>
      <line x1={pad} y1={H - 40} x2={W - pad} y2={H - 40} stroke="hsl(var(--border))" />
    </svg>
  );
}