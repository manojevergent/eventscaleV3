"use client";

import { useEffect, useState } from "react";
import { CalendarRange, CloudCog, Flame, Gauge, Hourglass, RefreshCw, TrendingDown, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { MetricCard } from "@/components/metric-card";
import { EmptyChart, HeatmapChart, LoadingChart, ScatterQuadrant, WaterfallChart, TrendChart } from "@/components/charts";
import { FetchError } from "@/components/fetch-error";
import { SetTitle } from "@/components/set-title";
import { useJsonFetch } from "@/lib/use-json-fetch";
import { useTimeTravel } from "@/lib/use-time-travel";
import { fmtCurrency, fmtCurrencyCompact, fmtPct } from "@/lib/format";
import { RegionCustomerDrilldown } from "@/components/region-customer-drilldown";
import { TimePicker } from "@/components/time-picker";
import { cn } from "@/lib/utils";

interface CostInsightsData {
  heatmap: Array<{ dow: string; hour: string; cost: number }>;
  heatTotal: number;
  peakHour: string;
  peakDow: string;
  weekendSharePct: number;
  waste: {
    idle: Array<{ id: string; name: string; service: string; region: string; provider: string; cost30d: number; utilization: number; wasted30d: number }>;
    watch: Array<{ id: string; name: string; service: string; region: string; provider: string; cost30d: number; utilization: number; wasted30d: number }>;
    all: Array<{ id: string; name: string; service: string; region: string; provider: string; cost30d: number; utilization: number; wasted30d: number }>;
    idleCount: number;
    watchCount: number;
    idleWasted: number;
    totalWasted: number;
    avgUtilization: number;
    utilizationAvailable: boolean;
  };
  waterfall: Array<{ label: string; value: number; kind: "start" | "delta" | "end"; deltaSign: "up" | "down" }>;
  waterfallDelta: number;
  burndowns: Array<{
    id: string; name: string; team: string; amount: number; spent: number; forecast: number;
    status: string; daysElapsed: number; daysInMonth: number; burnRate: number; overrunDate: string | null;
    series: Array<{ date: string; spend: number; budget: number; forecast: number }>;
  }>;
  burndownAtRisk: number;
  burndownOver: number;
  anomaly: Array<{ date: string; cost: number; expected: number; deviation: number; direction: string }>;
  anomalyCount: number;
  series: Array<{ date: string; total: number; expected: number; lower: number; upper: number }>;
}

const STATUS_OPTS = [
  { value: "on-track", label: "On track", cls: "bg-emerald-100 text-emerald-700" },
  { value: "at-risk", label: "At risk", cls: "bg-amber-100 text-amber-700" },
  { value: "over", label: "Over", cls: "bg-red-100 text-red-700" },
];

const WINDOWS = [7, 30, 90];

export default function CostInsightsPage() {
  const globalTime = useTimeTravel();
  const [days, setDays] = useState(30);

  useEffect(() => {
    if (globalTime.days) setDays(globalTime.days);
  }, [globalTime.days]);

  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);

  const queryUrl = globalTime.range === "custom" && globalTime.from && globalTime.to
    ? `/api/cost-insights?from=${globalTime.from}&to=${globalTime.to}`
    : `/api/cost-insights?days=${globalTime.days || days}`;

  const { data, loading, error, refetch } = useJsonFetch<CostInsightsData>(queryUrl);

  useEffect(() => {
    if (data) setUpdatedAt(new Date());
  }, [data]);

  const bandSeries = (data?.series || []).map((s) => ({ ...s, upperValue: s.upper }));
  const statusBadge = (s: string) => STATUS_OPTS.find((o) => o.value === s)?.cls || "bg-gray-100 text-gray-700";
  const heatPeak = Math.max(1, ...(data?.heatmap || []).map((c) => c.cost));

  return (
    <div className="space-y-6">
      <SetTitle title="Cost Intelligence" />
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Cost Intelligence</h1>
          <p className="text-sm text-muted-foreground">
            Heatmap, waste, waterfall, burn-down and anomaly visuals over real ledger data
          </p>
        </div>
        <div className="flex items-center gap-3">
          {updatedAt ? (
            <p className="hidden text-[11px] text-muted-foreground sm:block">
              as of {updatedAt.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}
            </p>
          ) : null}
          <button
            onClick={refetch}
            title="Refresh data"
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
          </button>
        </div>
      </div>

      {!loading && data && !data.heatTotal && !(data.series || []).length ? (
        <div className="flex flex-col items-start gap-4 rounded-lg border border-dashed p-6 sm:flex-row sm:items-center">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <CloudCog className="h-5 w-5" />
          </div>
          <div className="flex-1 space-y-1">
            <h3 className="text-sm font-semibold">No cloud cost data yet</h3>
            <p className="text-sm text-muted-foreground">
              Connect an AWS account to pull cost from Cost Explorer and populate cost intelligence. This build has mock
              and demo data permanently disabled.
            </p>
          </div>
          <Link
            href="/dashboard/settings"
            className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            <CloudCog className="h-4 w-4" /> Add AWS account
          </Link>
        </div>
      ) : null}

      {error ? (
        <Card>
          <CardContent>
            <FetchError message={error} onRetry={refetch} />
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <MetricCard title="Total spend" value={fmtCurrencyCompact(data?.heatTotal || 0)} delta={null} sub={days + " day window"} icon={CalendarRange} spark={data?.series?.map((s) => s.total)} />
            <MetricCard title="Peak hour" value={data?.peakHour || "—"} delta={null} sub={"on " + (data?.peakDow || "—")} icon={Flame} iconClass="bg-amber-500/10 text-amber-600" />
            <MetricCard
              title="Idle waste (30d)"
              value={data?.waste?.utilizationAvailable ? fmtCurrencyCompact(data.waste.idleWasted) : "—"}
              delta={null}
              sub={data?.waste?.utilizationAvailable ? data.waste.idleCount + " idle assets · " + fmtPct(100 - data.waste.avgUtilization) : "utilization data not available"}
              icon={Gauge}
              iconClass="bg-red-500/10 text-red-600"
            />
            <MetricCard title="Budgets at risk" value={String(data?.burndownAtRisk || 0)} delta={data?.burndownOver ? Math.abs(data.burndownOver) : null} sub={data?.burndownOver + " already over" + (data?.burndownAtRisk ? "" : " budget")} icon={Hourglass} iconClass="bg-violet-500/10 text-violet-600" />
          </div>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle>Spend heatmap — day of week × hour</CardTitle>
              <CardDescription>
                Hourly ledger intensity · {fmtPct(data?.weekendSharePct || 0)} of spend lands on weekends
              </CardDescription>
            </CardHeader>
            <CardContent>
              {loading ? (
                <LoadingChart height={260} />
              ) : (
                <HeatmapChart data={data?.heatmap || []} max={heatPeak * 0.6} format={fmtCurrencyCompact} />
              )}
            </CardContent>
          </Card>

          <div className="grid gap-6 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2">
                  <Gauge className="h-4 w-4 text-red-500" /> Cost vs utilization — waste quadrant
                </CardTitle>
                <CardDescription>
                  {data?.waste?.utilizationAvailable
                    ? "Top idle/waste assets · bubble size = 30d cost · red = <20% util, amber = <45%"
                    : "Bubble size = 30d cost · utilization data not available yet, so idle/waste coloring is disabled"}
                </CardDescription>
              </CardHeader>
              <CardContent>
                {loading ? (
                  <LoadingChart height={300} />
                ) : (
                  <ScatterQuadrant
                    data={data?.waste?.all || []}
                    height={300}
                    format={fmtCurrencyCompact}
                    showBands={data?.waste?.utilizationAvailable ?? false}
                  />
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2">
                  <TriangleAlert className="h-4 w-4 text-amber-500" /> Waste leaders
                </CardTitle>
                <CardDescription>Most recoverable idle spend</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {loading ? (
                  <LoadingChart height={180} />
                ) : !data?.waste?.utilizationAvailable ? (
                  <EmptyChart height={180} label="Utilization data not available" description="No CPU/utilization telemetry has been ingested yet, so idle assets can't be identified." />
                ) : (data?.waste?.idle || []).length === 0 ? (
                  <EmptyChart height={180} label="No idle assets" description="Nothing under 20% utilization in this window." />
                ) : (
                  (data?.waste?.idle || []).slice(0, 6).map((a) => (
                    <div key={a.id} className="flex items-center justify-between rounded-lg border p-2.5 transition-colors hover:bg-muted/40">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{a.name}</p>
                        <p className="text-xs text-muted-foreground">{a.service} · {a.region}</p>
                      </div>
                      <div className="text-right">
                        <p className="text-sm font-semibold text-red-600 tabular-nums">{fmtCurrency(a.wasted30d)}</p>
                        <p className="text-xs text-muted-foreground">{a.utilization}% util</p>
                      </div>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2">
                  <TrendingDown className="h-4 w-4 text-emerald-600" /> What moved the bill
                </CardTitle>
                <CardDescription>
                  Month-over-month waterfall by service · net {data?.waterfallDelta ? (data.waterfallDelta >= 0 ? "+" : "") + fmtCurrency(data.waterfallDelta) : "—"}
                </CardDescription>
              </CardHeader>
              <CardContent>
                {loading ? (
                  <LoadingChart height={240} />
                ) : (
                  <WaterfallChart data={data?.waterfall || []} format={fmtCurrencyCompact} />
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle>Expected spend band + anomalies</CardTitle>
                <CardDescription>
                  Actual vs mean ±1.5σ band · dots mark flagged days ({data?.anomalyCount || 0})
                </CardDescription>
              </CardHeader>
              <CardContent>
                {loading ? (
                  <LoadingChart height={240} />
                ) : (
                  <TrendChart
                    data={bandSeries}
                    xKey="date"
                    height={240}
                    format={fmtCurrencyCompact}
                    lines={[
                      { key: "total", name: "Actual", color: "#2563eb" },
                      { key: "expected", name: "Expected", color: "#64748b", dashed: true },
                      { key: "upperValue", name: "Upper band", color: "#94a3b8", dashed: true },
                    ]}
                  />
                )}
                {!loading && data?.anomaly?.length ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {data.anomaly.map((a, i) => (
                      <Badge key={i} variant={a.direction === "up" ? "destructive" : "secondary"}>
                        {a.date} {a.deviation > 0 ? "+" : ""}{a.deviation}σ
                      </Badge>
                    ))}
                  </div>
                ) : null}
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2">
                <Hourglass className="h-4 w-4 text-violet-600" /> Budget burn-down
              </CardTitle>
              <CardDescription>Run-rate vs limit with projected exhaustion date</CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              {loading ? (
                <LoadingChart height={120} />
              ) : (data?.burndowns || []).length === 0 ? (
                <EmptyChart height={140} label="No budgets configured" description="Create a budget to see run-rate burn-down." />
              ) : (
                (data?.burndowns || []).map((b) => (
                  <div key={b.id} className="rounded-lg border p-3 transition-colors hover:bg-muted/30">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-semibold">{b.name}</p>
                        <Badge className={statusBadge(b.status)}>{b.status}</Badge>
                        {b.overrunDate ? (
                          <Badge variant="outline">
                            <TriangleAlert className="mr-1 h-3 w-3 text-amber-500" />
                            overrun {b.overrunDate}
                          </Badge>
                        ) : null}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {fmtCurrency(b.spent)} of {fmtCurrency(b.amount)} · forecast {fmtCurrency(b.forecast)} · burn {b.burnRate}x
                      </p>
                    </div>
                    <div className="mb-2 h-2 overflow-hidden rounded-full bg-muted">
                      <div
                        className={"grow-x h-full rounded-full " + (b.status === "over" ? "bg-red-500" : b.status === "at-risk" ? "bg-amber-500" : "bg-emerald-500")}
                        style={{ width: Math.min(100, (b.spent / Math.max(1, b.amount)) * 100) + "%" }}
                      />
                    </div>
                    <TrendChart
                      data={b.series}
                      xKey="date"
                      height={120}
                      format={fmtCurrencyCompact}
                      lines={[
                        { key: "spend", name: "Spend", color: "#2563eb" },
                        { key: "budget", name: "Daily limit", color: "#dc2626", dashed: true },
                        { key: "forecast", name: "Projected", color: "#7c3aed", dashed: true },
                      ]}
                    />
                  </div>
                ))
              )}
            </CardContent>
          </Card>

          {/* 3-Level Region -> Customer -> Hourly Cost Drill-down */}
          <div className="pt-2">
            <RegionCustomerDrilldown />
          </div>
        </>
      )}
    </div>
  );
}
