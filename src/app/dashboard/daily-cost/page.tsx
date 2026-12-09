"use client";

import { useEffect, useState, useCallback } from "react";
import {
  BarChart,
  Bar,
  Cell,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
} from "recharts";
import {
  TrendingUp,
  TrendingDown,
  AlertTriangle,
  BarChart3,
  Calendar,
  Bell,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

import { SetTitle } from "@/components/set-title";
import { useTimeTravel } from "@/lib/use-time-travel";
import { LoadingChart } from "@/components/charts";
import { CHART_COLORS } from "@/components/charts";
import { fmtCurrency, fmtCurrencyCompact } from "@/lib/format";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import type { DailyCostSummary, DimSeries } from "@/lib/daily-cost-summary";

const DAY_OPTS = [7, 30, 60, 90];

function deltaBadge(pct: number | null) {
  if (pct === null) return <span className="text-muted-foreground text-xs">—</span>;
  const cls =
    pct > 15
      ? "text-destructive"
      : pct > 5
      ? "text-amber-600"
      : pct <= 0
      ? "text-emerald-600"
      : "text-foreground";
  return (
    <span className={cn("text-xs font-semibold tabular-nums", cls)}>
      {pct > 0 ? "+" : ""}
      {pct.toFixed(1)}%
    </span>
  );
}

interface TooltipPayloadEntry {
  dataKey?: string | number;
  value?: number;
  color?: string;
}

interface DrilldownPayload {
  date: string;
  dimension: string;
  dimensionValue: string;
  total: number;
  avgBaseline: number;
  incremental: number;
  hourly: Array<{ hour: string; cost: number }>;
  topAssets: Array<{ name: string; type: string; region: string; service: string; cost: number }>;
}

function StackedTooltip({
  active,
  payload,
  label,
  avgLine,
}: {
  active?: boolean;
  payload?: TooltipPayloadEntry[];
  label?: string;
  avgLine?: number;
}) {
  if (!active || !payload?.length) return null;
  const total = payload.reduce((s, p) => s + (Number(p.value) || 0), 0);
  const incremental = avgLine != null ? total - avgLine : null;
  return (
    <div className="rounded-lg border bg-background/95 p-3 shadow-xl backdrop-blur text-xs space-y-1 min-w-[180px]">
      <p className="font-semibold border-b pb-1 font-mono">{label}</p>
      <div className="flex justify-between font-bold">
        <span>Total</span>
        <span>{fmtCurrency(total)}</span>
      </div>
      {avgLine != null && (
        <div className="flex justify-between border-t pt-1">
          <span className="text-muted-foreground">Avg baseline</span>
          <span className="tabular-nums">{fmtCurrency(avgLine)}</span>
        </div>
      )}
      {incremental != null && (
        <div className="flex justify-between font-semibold">
          <span className={incremental > 0 ? "text-destructive" : "text-emerald-600"}>
            {incremental > 0 ? "Above avg" : "Below avg"}
          </span>
          <span className={cn("tabular-nums", incremental > 0 ? "text-destructive" : "text-emerald-600")}>
            {incremental > 0 ? "+" : ""}{fmtCurrency(incremental)}
          </span>
        </div>
      )}
      {[...payload].reverse().map((p, i) => (
        <div key={i} className="flex items-center justify-between gap-2 border-t pt-1 first:border-0 first:pt-0">
          <span className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-sm flex-shrink-0" style={{ background: p.color }} />
            <span className="text-muted-foreground truncate max-w-[100px]">{p.dataKey}</span>
          </span>
          <span className="tabular-nums font-medium">{fmtCurrencyCompact(Number(p.value) || 0)}</span>
        </div>
      ))}
    </div>
  );
}

function RankedTooltip({ active, payload }: { active?: boolean; payload?: TooltipPayloadEntry[] }) {
  if (!active || !payload?.length) return null;
  const p = payload[0] as TooltipPayloadEntry & { payload?: { dodPct?: number | null; wowPct?: number | null } };
  const val = Number(p.value) || 0;
  const dod = p.payload?.dodPct;
  const wow = p.payload?.wowPct;
  return (
    <div className="rounded-lg border bg-background/95 px-3 py-2 shadow-xl backdrop-blur text-xs space-y-1 min-w-[160px]">
      <p className="font-semibold border-b pb-1">{p.dataKey === "avgDaily" ? "Avg daily" : String(p.dataKey)}</p>
      <div className="flex justify-between"><span className="text-muted-foreground">Avg/day</span><span className="tabular-nums font-bold">{fmtCurrency(val)}</span></div>
      {dod != null && <div className="flex justify-between"><span className="text-muted-foreground">DoD</span><span className={cn("tabular-nums", dod > 5 ? "text-destructive" : dod <= 0 ? "text-emerald-600" : "")}>{dod > 0 ? "+" : ""}{dod.toFixed(1)}%</span></div>}
      {wow != null && <div className="flex justify-between"><span className="text-muted-foreground">WoW</span><span className={cn("tabular-nums", wow > 5 ? "text-destructive" : wow <= 0 ? "text-emerald-600" : "")}>{wow > 0 ? "+" : ""}{wow.toFixed(1)}%</span></div>}
    </div>
  );
}

function ChartLegend({
  series,
  solo,
  onToggle,
}: {
  series: Array<{ name: string; color: string }>;
  solo: string | null;
  onToggle: (name: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1.5 mt-2 px-1">
      {series.map((s) => {
        const inactive = solo !== null && solo !== s.name;
        const active = solo === s.name;
        return (
          <button
            key={s.name}
            onClick={() => onToggle(s.name)}
            className={cn(
              "flex items-center gap-1.5 text-xs rounded px-1.5 py-0.5 transition-all select-none",
              inactive ? "opacity-30" : "opacity-100",
              active ? "ring-1 ring-offset-1 ring-border bg-muted" : "hover:bg-muted"
            )}
            title={active ? `Show all` : `Isolate ${s.name}`}
          >
            <span
              className="h-2.5 w-2.5 rounded-sm flex-shrink-0"
              style={{ background: s.color }}
            />
            <span className="font-mono">{s.name}</span>
          </button>
        );
      })}
    </div>
  );
}

export default function DailyCostPage() {
  const globalTime = useTimeTravel();
  const [days, setDays] = useState(30);

  useEffect(() => {
    if (globalTime.days) setDays(globalTime.days);
  }, [globalTime.days]);
  const [dimension, setDimension] = useState<"region" | "customer">("region");
  const [data, setData] = useState<DailyCostSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [soloSeries, setSoloSeries] = useState<string | null>(null);

  const toggleSeries = useCallback((name: string) => {
    setSoloSeries((prev) => (prev === name ? null : name));
  }, []);

  const [avgMode, setAvgMode] = useState<"auto" | "manual">("auto");
  const [manualAvgStr, setManualAvgStr] = useState("");

  const [dodThreshold, setDodThreshold] = useState("20");
  const [dodSeverity, setDodSeverity] = useState("medium");
  const [wowThreshold, setWowThreshold] = useState("25");
  const [wowSeverity, setWowSeverity] = useState("medium");
  const [alertSaving, setAlertSaving] = useState<string | null>(null);
  const [drilldown, setDrilldown] = useState<{ date: string; total: number; incremental: number } | null>(null);
  const [drilldownData, setDrilldownData] = useState<DrilldownPayload | null>(null);
  const [drilldownLoading, setDrilldownLoading] = useState(false);

  useEffect(() => {
    setLoading(true);
    fetch(`/api/cost/daily-avg?days=${days}`)
      .then((r) => r.json())
      .then((d) => {
        setData(d);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [days]);

  const dimSeries: DimSeries[] = dimension === "region" ? (data?.byRegion ?? []) : (data?.byCustomer ?? []);
  const allSeries = dimSeries;
  const topSeries = dimSeries.slice(0, 8);
  const otherSeries = dimSeries.slice(8);

  useEffect(() => { setSoloSeries(null); setDrilldown(null); setDrilldownData(null); }, [dimension]);

  const legendItems = [
    ...topSeries.map((s, i) => ({ name: s.name, color: CHART_COLORS[i % CHART_COLORS.length] })),
    ...(otherSeries.length > 0 ? [{ name: "Others", color: "#94a3b8" }] : []),
  ];
  const visibleSeries = soloSeries ? topSeries.filter((s) => s.name === soloSeries) : topSeries;
  const showOthers = otherSeries.length > 0 && !soloSeries;
  const fleetDaily = data?.fleetDaily ?? [];

  // Compute auto avg from visible series daily totals
  const dailyTotalsVisible = (data?.dates ?? []).map((date) =>
    visibleSeries.reduce((sum, s) => {
      const row = s.series.find((r) => r.date === date);
      return sum + (row?.total ?? 0);
    }, 0)
  );
  const autoAvg = dailyTotalsVisible.length > 0
    ? dailyTotalsVisible.reduce((a, b) => a + b, 0) / dailyTotalsVisible.length
    : 0;
  const effectiveAvg = avgMode === "manual" && manualAvgStr !== ""
    ? Math.max(0, Number(manualAvgStr) || 0)
    : autoAvg;

  const shortToFullDate: Record<string, string> = Object.fromEntries(
    (data?.dates ?? []).map((d) => [d.slice(5), d])
  );

  const barChartData = (data?.dates ?? []).map((date) => {
    const point: Record<string, string | number> = { date: date.slice(5) };
    for (const s of topSeries) {
      const row = s.series.find((r) => r.date === date);
      point[s.name] = row?.total ?? 0;
    }
    if (otherSeries.length > 0) {
      point["Others"] = otherSeries.reduce((sum, s) => {
        const row = s.series.find((r) => r.date === date);
        return sum + (row?.total ?? 0);
      }, 0);
    }
    return point;
  });

  const dodChartData = fleetDaily
    .filter((r) => r.dodPct !== null)
    .map((r) => ({ date: r.date.slice(5), dod: r.dodPct }));

  const lastFleet = fleetDaily[fleetDaily.length - 1];
  const todayTotal = lastFleet?.total ?? 0;
  const fleetDodPct = lastFleet?.dodPct ?? null;
  const fleetWowPct = lastFleet?.wowPct ?? null;
  const avgDaily =
    fleetDaily.length > 0
      ? fleetDaily.reduce((s, r) => s + r.total, 0) / fleetDaily.length
      : 0;

  async function createAlert(metric: string, threshold: string, severity: string) {
    const t = Number(threshold);
    if (!t || t <= 0) {
      toast.error("Enter a valid threshold > 0");
      return;
    }
    setAlertSaving(metric);
    try {
      const name =
        metric === "cost.daily.dod"
          ? `Daily cost day-over-day > ${t}%`
          : `Daily cost week-over-week > ${t}%`;
      const res = await fetch("/api/alert-rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, metric, operator: "gt", threshold: t, severity }),
      });
      if (!res.ok) throw new Error(await res.text());
      toast.success("Alert rule created — view in Alerts");
    } catch (err) {
      toast.error("Failed to create alert: " + String(err));
    } finally {
      setAlertSaving(null);
    }
  }

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      <SetTitle title="Daily Average Cost" />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <BarChart3 className="h-5 w-5 text-primary" />
          <h1 className="text-xl font-semibold">Daily Average Cost</h1>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1 border rounded-md p-1">
            {DAY_OPTS.map((d) => (
              <button
                key={d}
                onClick={() => setDays(d)}
                className={cn(
                  "px-3 py-1 text-xs rounded transition-colors",
                  days === d ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"
                )}
              >
                {d}d
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1 border rounded-md p-1">
            {(["region", "customer"] as const).map((d) => (
              <button
                key={d}
                onClick={() => setDimension(d)}
                className={cn(
                  "px-3 py-1 text-xs rounded capitalize transition-colors",
                  dimension === d ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"
                )}
              >
                {d}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[
          {
            label: "Today's Fleet Spend",
            value: fmtCurrency(todayTotal),
            icon: <Calendar className="h-4 w-4 text-muted-foreground" />,
          },
          {
            label: "Day-over-Day",
            value: fleetDodPct !== null ? (fleetDodPct > 0 ? "+" : "") + fleetDodPct.toFixed(1) + "%" : "—",
            icon:
              fleetDodPct !== null && fleetDodPct > 0 ? (
                <TrendingUp className="h-4 w-4 text-destructive" />
              ) : (
                <TrendingDown className="h-4 w-4 text-emerald-600" />
              ),
            cls:
              fleetDodPct !== null
                ? fleetDodPct > 15
                  ? "text-destructive"
                  : fleetDodPct <= 0
                  ? "text-emerald-600"
                  : "text-amber-600"
                : "",
          },
          {
            label: "Week-over-Week",
            value: fleetWowPct !== null ? (fleetWowPct > 0 ? "+" : "") + fleetWowPct.toFixed(1) + "%" : "—",
            icon:
              fleetWowPct !== null && fleetWowPct > 0 ? (
                <TrendingUp className="h-4 w-4 text-destructive" />
              ) : (
                <TrendingDown className="h-4 w-4 text-emerald-600" />
              ),
            cls:
              fleetWowPct !== null
                ? fleetWowPct > 15
                  ? "text-destructive"
                  : fleetWowPct <= 0
                  ? "text-emerald-600"
                  : "text-amber-600"
                : "",
          },
          {
            label: `Avg Daily (${days}d)`,
            value: fmtCurrency(avgDaily),
            icon: <BarChart3 className="h-4 w-4 text-muted-foreground" />,
          },
        ].map((card, i) => (
          <Card key={i}>
            <CardContent className="p-4">
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs text-muted-foreground">{card.label}</span>
                {card.icon}
              </div>
              <p className={cn("text-xl font-bold tabular-nums", card.cls)}>{card.value}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">
              Daily Cost by {dimension === "region" ? "Region" : "Customer"}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {loading ? (
              <LoadingChart />
            ) : barChartData.length === 0 ? (
              <div className="h-48 flex items-center justify-center text-muted-foreground text-sm">No data</div>
            ) : (
              <>
              <ResponsiveContainer width="100%" height={240}>
                <BarChart
                  data={barChartData}
                  margin={{ top: 4, right: 8, left: 0, bottom: 0 }}
                  style={{ cursor: "pointer" }}
                  onClick={(chartData) => {
                    if (!chartData?.activePayload?.length) return;
                    const total = (chartData.activePayload as Array<{ value: number }>).reduce((s, p) => s + (p.value || 0), 0);
                    if (effectiveAvg > 0 && total <= effectiveAvg) return;
                    const shortDate = chartData.activeLabel as string;
                    const fullDate = shortToFullDate[shortDate] ?? shortDate;
                    setDrilldown({ date: fullDate, total, incremental: total - effectiveAvg });
                    setDrilldownData(null);
                    setDrilldownLoading(true);
                    const dim = soloSeries ? dimension : "all";
                    const dimVal = soloSeries ?? "";
                    fetch(`/api/cost/daily-avg/drilldown?date=${fullDate}&dimension=${encodeURIComponent(dim)}&value=${encodeURIComponent(dimVal)}`)
                      .then((r) => r.json())
                      .then((d) => { setDrilldownData(d?.error ? null : d); setDrilldownLoading(false); })
                      .catch(() => setDrilldownLoading(false));
                  }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                  <XAxis dataKey="date" tick={{ fontSize: 10 }} tickLine={false} axisLine={false} />
                  <YAxis
                    tick={{ fontSize: 10 }}
                    tickLine={false}
                    axisLine={false}
                    tickFormatter={(v) => fmtCurrencyCompact(v)}
                    width={56}
                  />
                  <Tooltip content={(props) => <StackedTooltip active={props.active} payload={props.payload as TooltipPayloadEntry[] | undefined} label={String(props.label ?? "")} avgLine={effectiveAvg} />} />
                  {effectiveAvg > 0 && (
                    <ReferenceLine
                      y={effectiveAvg}
                      stroke="hsl(var(--foreground))"
                      strokeDasharray="5 3"
                      strokeWidth={1.5}
                      label={{ value: `Avg ${fmtCurrencyCompact(effectiveAvg)}`, position: "insideTopRight", fontSize: 10, fill: "hsl(var(--muted-foreground))" }}
                    />
                  )}
                  {visibleSeries.map((s, i) => {
                    const originalIdx = topSeries.findIndex((t) => t.name === s.name);
                    const isLast = !showOthers && visibleSeries[visibleSeries.length - 1]?.name === s.name;
                    return (
                      <Bar
                        key={s.name}
                        dataKey={s.name}
                        stackId="a"
                        fill={CHART_COLORS[originalIdx % CHART_COLORS.length]}
                        radius={isLast ? [2, 2, 0, 0] : [0, 0, 0, 0]}
                      />
                    );
                  })}
                  {showOthers && (
                    <Bar key="Others" dataKey="Others" stackId="a" fill="#94a3b8" radius={[2, 2, 0, 0]} />
                  )}
                </BarChart>
              </ResponsiveContainer>
              <ChartLegend series={legendItems} solo={soloSeries} onToggle={toggleSeries} />
              <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-2">
                <span className="text-xs text-muted-foreground">Avg baseline:</span>
                <button
                  onClick={() => setAvgMode("auto")}
                  className={cn(
                    "text-xs px-2 py-0.5 rounded border transition-colors",
                    avgMode === "auto" ? "bg-primary text-primary-foreground border-primary" : "border-input hover:bg-muted"
                  )}
                >
                  Auto — {fmtCurrency(autoAvg)}/day
                </button>
                <button
                  onClick={() => setAvgMode("manual")}
                  className={cn(
                    "text-xs px-2 py-0.5 rounded border transition-colors",
                    avgMode === "manual" ? "bg-primary text-primary-foreground border-primary" : "border-input hover:bg-muted"
                  )}
                >
                  Manual
                </button>
                {avgMode === "manual" && (
                  <div className="flex items-center gap-1">
                    <span className="text-xs text-muted-foreground">$</span>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={manualAvgStr}
                      onChange={(e) => setManualAvgStr(e.target.value)}
                      placeholder={String(Math.round(autoAvg))}
                      className="h-6 w-28 rounded border border-input bg-background px-2 text-xs tabular-nums"
                    />
                    <span className="text-xs text-muted-foreground">/day</span>
                  </div>
                )}
              </div>
              </>
            )}
          </CardContent>
        </Card>

      {drilldown && (
        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 flex-wrap">
                <CardTitle className="text-sm font-medium">Spike Detail — {drilldown.date}</CardTitle>
                {drilldown.incremental > 0 && (
                  <Badge variant="destructive" className="text-xs">+{fmtCurrency(drilldown.incremental)} above avg</Badge>
                )}
              </div>
              <Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => { setDrilldown(null); setDrilldownData(null); }}>✕</Button>
            </div>
          </CardHeader>
          <CardContent>
            {drilldownLoading ? (
              <LoadingChart />
            ) : drilldownData ? (
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
                <div>
                  <p className="text-xs font-medium text-muted-foreground mb-2">Hourly Cost Breakdown</p>
                  <ResponsiveContainer width="100%" height={200}>
                    {(() => {
                      const hourly = drilldownData.hourly ?? [];
                      const avgHr = drilldownData.avgBaseline > 0 ? drilldownData.avgBaseline / 24 : 0;
                      // Find first hour that exceeds avg (spike start), and peak hour
                      const spikeStart = hourly.find(h => h.cost > avgHr);
                      const peakHour = hourly.reduce((best, h) => h.cost > (best?.cost ?? 0) ? h : best, hourly[0]);
                      return (
                        <LineChart data={hourly} margin={{ top: 16, right: 8, left: 0, bottom: 0 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                          <XAxis dataKey="hour" tick={{ fontSize: 9 }} tickLine={false} axisLine={false} />
                          <YAxis tick={{ fontSize: 9 }} tickLine={false} axisLine={false} tickFormatter={(v) => fmtCurrencyCompact(v)} width={50} />
                          <Tooltip formatter={(v: number) => [fmtCurrency(v), "Cost"]} />
                          {avgHr > 0 && (
                            <ReferenceLine y={avgHr} stroke="hsl(var(--muted-foreground))" strokeDasharray="4 2" label={{ value: "Avg/hr", position: "insideTopRight", fontSize: 9, fill: "hsl(var(--muted-foreground))" }} />
                          )}
                          {spikeStart && spikeStart.hour !== peakHour?.hour && (
                            <ReferenceLine x={spikeStart.hour} stroke="#f59e0b" strokeDasharray="3 2" strokeWidth={1.5}
                              label={{ value: "▲ spike start", position: "insideTopLeft", fontSize: 8, fill: "#f59e0b" }} />
                          )}
                          {peakHour && (
                            <ReferenceLine x={peakHour.hour} stroke="#ef4444" strokeWidth={1.5}
                              label={{ value: `⬆ peak ${fmtCurrencyCompact(peakHour.cost)}`, position: "insideTopRight", fontSize: 8, fill: "#ef4444" }} />
                          )}
                          <Line type="monotone" dataKey="cost" stroke={CHART_COLORS[0]} strokeWidth={2}
                            dot={(props) => {
                              const { cx, cy, payload } = props as { cx: number; cy: number; payload: { hour: string; cost: number } };
                              if (payload.hour === peakHour?.hour) {
                                return <circle key={payload.hour} cx={cx} cy={cy} r={5} fill="#ef4444" stroke="#fff" strokeWidth={1.5} />;
                              }
                              return <g key={payload.hour} />;
                            }}
                            activeDot={{ r: 4 }}
                          />
                        </LineChart>
                      );
                    })()}
                  </ResponsiveContainer>
                </div>
                <div>
                  <p className="text-xs font-medium text-muted-foreground mb-2">Top Services by Cost</p>
                  <div className="overflow-x-auto max-h-[220px] overflow-y-auto">
                    <table className="w-full text-xs">
                      <thead className="sticky top-0 bg-background">
                        <tr className="border-b">
                          <th className="text-left py-1 font-medium text-muted-foreground">Service</th>
                          <th className="text-left py-1 font-medium text-muted-foreground">Region</th>
                          <th className="text-right py-1 font-medium text-muted-foreground">Cost</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(drilldownData.topAssets ?? []).map((a, i) => (
                          <tr key={i} className="border-b hover:bg-muted/30">
                            <td className="py-1 font-medium">{a.service}</td>
                            <td className="py-1 text-muted-foreground font-mono text-[10px]">{a.region}</td>
                            <td className="py-1 text-right tabular-nums font-semibold">{fmtCurrency(a.cost)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No detail available</p>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium capitalize">
              Avg Daily Spend Ranked by {dimension}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {loading ? (
              <LoadingChart />
            ) : allSeries.length === 0 ? (
              <div className="h-48 flex items-center justify-center text-muted-foreground text-sm">No data</div>
            ) : (() => {
              const ranked = [...allSeries]
                .map((s, i) => ({ ...s, color: CHART_COLORS[i % CHART_COLORS.length] }))
                .sort((a, b) => b.avgDaily - a.avgDaily);
              const maxVal = ranked[0]?.avgDaily ?? 1;
              return (
                <ResponsiveContainer width="100%" height={Math.max(200, ranked.length * 32 + 20)}>
                  <BarChart layout="vertical" data={ranked} margin={{ top: 4, right: 70, left: 4, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" horizontal={false} />
                    <XAxis
                      type="number"
                      tick={{ fontSize: 10 }}
                      tickLine={false}
                      axisLine={false}
                      tickFormatter={(v) => fmtCurrencyCompact(v)}
                      domain={[0, maxVal * 1.15]}
                    />
                    <YAxis
                      type="category"
                      dataKey="name"
                      tick={{ fontSize: 10 }}
                      tickLine={false}
                      axisLine={false}
                      width={90}
                    />
                    <Tooltip content={(props) => <RankedTooltip active={props.active} payload={props.payload as TooltipPayloadEntry[] | undefined} />} />
                    <Bar dataKey="avgDaily" radius={[0, 3, 3, 0]} label={{ position: "right", fontSize: 10, formatter: (v: number) => fmtCurrencyCompact(v) }}>
                      {ranked.map((entry) => (
                        <Cell key={entry.name} fill={entry.color} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              );
            })()}
          </CardContent>
        </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-medium capitalize">
            {dimension === "region" ? "Region" : "Customer"} Breakdown
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {loading ? (
            <div className="p-4">
              <LoadingChart />
            </div>
          ) : allSeries.length === 0 ? (
            <div className="p-6 text-center text-muted-foreground text-sm">No data</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/40">
                    <th className="text-left px-4 py-2 font-medium text-muted-foreground capitalize">
                      {dimension}
                    </th>
                    <th className="text-right px-4 py-2 font-medium text-muted-foreground">Avg Daily</th>
                    <th className="text-right px-4 py-2 font-medium text-muted-foreground">Last Day</th>
                    <th className="text-right px-4 py-2 font-medium text-muted-foreground">DoD %</th>
                    <th className="text-right px-4 py-2 font-medium text-muted-foreground">WoW %</th>
                    <th className="text-right px-4 py-2 font-medium text-muted-foreground">Total ({days}d)</th>
                  </tr>
                </thead>
                <tbody>
                  {allSeries.map((s, i) => {
                    const lastRow = s.series[s.series.length - 1];
                    return (
                      <tr key={s.name} className="border-b hover:bg-muted/30 transition-colors">
                        <td className="px-4 py-2">
                          <div className="flex items-center gap-2">
                            <span
                              className="h-2.5 w-2.5 rounded-sm flex-shrink-0"
                              style={{ background: CHART_COLORS[i % CHART_COLORS.length] }}
                            />
                            <span className="font-medium truncate max-w-[180px]">{s.name}</span>
                          </div>
                        </td>
                        <td className="px-4 py-2 text-right tabular-nums">{fmtCurrency(s.avgDaily)}</td>
                        <td className="px-4 py-2 text-right tabular-nums">{fmtCurrency(lastRow?.total ?? 0)}</td>
                        <td className="px-4 py-2 text-right">{deltaBadge(s.dodPct)}</td>
                        <td className="px-4 py-2 text-right">{deltaBadge(s.wowPct)}</td>
                        <td className="px-4 py-2 text-right tabular-nums text-muted-foreground">
                          {fmtCurrency(s.totalSpend)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <div className="flex items-center gap-2">
            <Bell className="h-4 w-4 text-primary" />
            <CardTitle className="text-sm font-medium">Configure Cost Spike Alerts</CardTitle>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="border rounded-lg p-4 space-y-3">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-amber-500" />
                <span className="text-sm font-medium">Day-over-Day Alert</span>
                <Badge variant="outline" className="text-xs">cost.daily.dod</Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                Fire when today&apos;s fleet spend increases by more than X% compared to yesterday.
              </p>
              <div className="flex items-end gap-2">
                <div className="space-y-1 flex-1">
                  <Label className="text-xs">Threshold (%)</Label>
                  <Input
                    type="number"
                    min="1"
                    max="500"
                    value={dodThreshold}
                    onChange={(e) => setDodThreshold(e.target.value)}
                    className="h-8 text-sm"
                    placeholder="20"
                  />
                </div>
                <div className="space-y-1 w-32">
                  <Label className="text-xs">Severity</Label>
                  <select value={dodSeverity} onChange={e => setDodSeverity(e.target.value)} className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs">
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                    <option value="critical">Critical</option>
                  </select>
                </div>
                <Button
                  size="sm"
                  className="h-8 whitespace-nowrap"
                  disabled={alertSaving === "cost.daily.dod"}
                  onClick={() => createAlert("cost.daily.dod", dodThreshold, dodSeverity)}
                >
                  {alertSaving === "cost.daily.dod" ? "Saving…" : "Create Rule"}
                </Button>
              </div>
            </div>

            <div className="border rounded-lg p-4 space-y-3">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-amber-500" />
                <span className="text-sm font-medium">Week-over-Week Alert</span>
                <Badge variant="outline" className="text-xs">cost.daily.wow</Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                Fire when today&apos;s fleet spend exceeds the 7-day rolling average by more than X%.
              </p>
              <div className="flex items-end gap-2">
                <div className="space-y-1 flex-1">
                  <Label className="text-xs">Threshold (%)</Label>
                  <Input
                    type="number"
                    min="1"
                    max="500"
                    value={wowThreshold}
                    onChange={(e) => setWowThreshold(e.target.value)}
                    className="h-8 text-sm"
                    placeholder="25"
                  />
                </div>
                <div className="space-y-1 w-32">
                  <Label className="text-xs">Severity</Label>
                  <select value={wowSeverity} onChange={e => setWowSeverity(e.target.value)} className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs">
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                    <option value="critical">Critical</option>
                  </select>
                </div>
                <Button
                  size="sm"
                  className="h-8 whitespace-nowrap"
                  disabled={alertSaving === "cost.daily.wow"}
                  onClick={() => createAlert("cost.daily.wow", wowThreshold, wowSeverity)}
                >
                  {alertSaving === "cost.daily.wow" ? "Saving…" : "Create Rule"}
                </Button>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
