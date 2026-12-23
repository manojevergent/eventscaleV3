"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CloudCog, DollarSign, Download, Sparkles, TrendingUp, CalendarDays } from "lucide-react";
import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { MetricCard } from "@/components/metric-card";
import { AwsServiceIcon, resolveAwsService } from "@/components/aws-service-icon";
import { CHART_COLORS, EmptyChart, LoadingChart, Sparkline, StackedBarChart, TrendChart } from "@/components/charts";
import { SetTitle } from "@/components/set-title";
import { fmtCurrency, fmtCurrencyCompact, fmtPct } from "@/lib/format";
import { downloadCsv } from "@/lib/csv";
import { useSelectedAccount } from "@/lib/use-account";
import { useTimeTravel } from "@/lib/use-time-travel";
import { cn } from "@/lib/utils";

interface CostData {
  total: number;
  previousTotal: number;
  changePct: number;
  dailyAverage: number;
  forecastNext30: number;
  series: Array<{ time: string; total: number; previous: number; change: number; forecast?: number; groups?: Record<string, number> }>;
  groups: Array<{ key: string; total: number; changePct: number; share: number; spark: number[] }>;
  anomalies: Array<{ date: string; key: string; deviation: number; severity: string }>;
  accounts?: Array<{ id: string; name: string; provider: string; total: number; monthlyRunRate: number }>;
}

const DAY_OPTS = [7, 30, 60, 90];
const GROUP_OPTS = [
  { value: "service", label: "Service" },
  { value: "region", label: "Region" },
  { value: "account", label: "Account" },
  { value: "team", label: "Team (showback)" },
  { value: "env", label: "Environment" },
  { value: "none", label: "None" },
];
const GRAN_OPTS = [
  { value: "daily", label: "Daily" },
  { value: "hourly", label: "Hourly" },
];
const METRIC_OPTS = [
  { value: "amortized", label: "Amortized" },
  { value: "unblended", label: "Unblended" },
];

export default function CostPage() {
  const { accountId } = useSelectedAccount();
  const { days: timeTravelDays } = useTimeTravel();
  const [days, setDays] = useState(30);

  useEffect(() => {
    setDays(timeTravelDays);
  }, [timeTravelDays]);
  const [granularity, setGranularity] = useState("daily");
  const [groupBy, setGroupBy] = useState("service");
  const [metric, setMetric] = useState("amortized");
  const [forecast, setForecast] = useState(true);
  const [data, setData] = useState<CostData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [chartType, setChartType] = useState<"bars" | "area">("bars");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    const q = new URLSearchParams({
      days: String(days),
      granularity,
      groupBy,
      metric,
      forecast: forecast ? "1" : "0",
    });
    if (accountId) q.set("accountId", accountId);
    try {
      const res = await fetch("/api/cost?" + q.toString());
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to load cost data");
      setData(json);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message || "Failed to load cost data" : "Failed to load cost data");
    } finally {
      setLoading(false);
    }
  }, [accountId, days, granularity, groupBy, metric, forecast]);

  useEffect(() => {
    load();
  }, [load]);

  const seriesData = (data?.series || []).map((p) => ({ ...p, forecastValue: p.forecast }));

  const barChart = useMemo(() => {
    const allGroups = data?.groups || [];
    const top = allGroups.slice(0, 8);
    const rest = allGroups.slice(8);
    const otherTotal = rest.reduce((sum, g) => sum + (Number(g.total) || 0), 0);
    const barSeries = top.map((g, i) => ({
      key: `g${i}`,
      name: g.key,
      color: CHART_COLORS[i % CHART_COLORS.length],
    }));
    if (otherTotal > 0) barSeries.push({ key: "other", name: "Other", color: "#64748b" });
    if (barSeries.length === 0) barSeries.push({ key: "total", name: "Total", color: "#2563eb" });

    const rows = (data?.series || [])
      .filter((p) => p.forecast == null)
      .map((p) => {
        const row: Record<string, unknown> = { time: p.time };
        if (top.length === 0) {
          row.total = Number(p.total) || 0;
          return row;
        }
        let topSum = 0;
        top.forEach((g, i) => {
          const value = Number(p.groups?.[g.key] ?? 0) || 0;
          row[`g${i}`] = value;
          topSum += value;
        });
        if (otherTotal > 0) row.other = Math.max(0, (Number(p.total) || 0) - topSum);
        return row;
      });
    return { rows, series: barSeries };
  }, [data]);

  return (
    <div className="space-y-6">
      <SetTitle title="Cost & Spend" />
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Cost &amp; Spend</h1>
          <p className="text-sm text-muted-foreground">
            {accountId ? "Cost for the selected account" : "Aggregated across all cloud accounts"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SelectGroup label="Days" value={String(days)} onChange={(v) => setDays(Number(v))} options={DAY_OPTS.map((d) => ({ value: String(d), label: d + "d" }))} />
          <SelectGroup label="Granularity" value={granularity} onChange={setGranularity} options={GRAN_OPTS} />
          <SelectGroup label="Group by" value={groupBy} onChange={setGroupBy} options={GROUP_OPTS} />
          <SelectGroup label="Metric" value={metric} onChange={setMetric} options={METRIC_OPTS} />
          <button
            onClick={() => setForecast((f) => !f)}
            className={cn(
              "cursor-pointer flex items-center gap-1.5 rounded-md border px-3 py-2 text-sm font-medium",
              forecast ? "border-primary/40 bg-primary/10 text-primary" : "text-muted-foreground"
            )}
          >
            <Sparkles className="h-4 w-4" /> Forecast {forecast ? "on" : "off"}
          </button>
          <button
            onClick={() =>
              downloadCsv("cost-breakdown.csv", (data?.groups || []).map((g) => ({ group: g.key, total: g.total, change_pct: g.changePct, share_pct: g.share })))
            }
            disabled={!data?.groups?.length}
            className="flex cursor-pointer items-center gap-1.5 rounded-md border px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Download className="h-4 w-4" /> CSV
          </button>
        </div>
      </div>

      {error ? <p className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p> : null}

      {!loading && data && data.total === 0 && (data.series || []).length === 0 ? (
        <div className="flex flex-col items-start gap-4 rounded-lg border border-dashed p-6 sm:flex-row sm:items-center">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <CloudCog className="h-5 w-5" />
          </div>
          <div className="flex-1 space-y-1">
            <h3 className="text-sm font-semibold">No cloud cost data yet</h3>
            <p className="text-sm text-muted-foreground">
              Connect an AWS account to pull cost from Cost Explorer and populate this dashboard. This build has mock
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

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard title="Total spend" value={fmtCurrencyCompact(data?.total || 0)} delta={data ? data.changePct : null} invertDelta sub={`last ${days} days`} icon={DollarSign} spark={data?.series.filter((p) => p.forecast == null).map((p) => p.total)} />
        <MetricCard title="Daily average" value={fmtCurrencyCompact(data?.dailyAverage || 0)} delta={null} sub="amortized, per day" icon={CalendarDays} iconClass="bg-cyan-500/10 text-cyan-600" />
        <MetricCard title="Forecast next 30d" value={fmtCurrencyCompact(data?.forecastNext30 || 0)} delta={data ? Math.round(((data.forecastNext30 - data.total) / (data.total || 1)) * 100) : null} invertDelta sub="projected run" icon={TrendingUp} iconClass="bg-violet-500/10 text-violet-600" />
        <MetricCard title={`Top ${groupBy === "none" ? "total" : groupBy}`} value={data?.groups?.[0]?.key || "-"} delta={data?.groups?.[0] ? data.groups[0].changePct : null} invertDelta sub={data?.groups?.[0] ? fmtCurrency(data.groups[0].total) + " total" : "no data"} icon={Sparkles} iconClass="bg-amber-500/10 text-amber-600" />
      </div>

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-3 pb-2">
          <div>
            <CardTitle>Spend over time</CardTitle>
            <CardDescription>
              {metric} cost, {granularity} · stacked by {groupBy === "none" ? "total" : groupBy}
            </CardDescription>
          </div>
          <div className="flex shrink-0 items-center rounded-md border p-0.5 text-xs">
            <button
              onClick={() => setChartType("bars")}
              className={cn(
                "cursor-pointer rounded px-2.5 py-1 font-medium transition-colors",
                chartType === "bars" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
              )}
            >
              Bars
            </button>
            <button
              onClick={() => setChartType("area")}
              className={cn(
                "cursor-pointer rounded px-2.5 py-1 font-medium transition-colors",
                chartType === "area" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
              )}
            >
              Area
            </button>
          </div>
        </CardHeader>
        <CardContent>
          {loading ? (
            <LoadingChart height={320} />
          ) : chartType === "bars" ? (
            <StackedBarChart
              data={barChart.rows}
              xKey="time"
              height={320}
              format={fmtCurrencyCompact}
              series={barChart.series}
            />
          ) : (
            <TrendChart
              data={seriesData}
              xKey="time"
              height={320}
              format={fmtCurrencyCompact}
              lines={[
                { key: "total", name: "Spend", color: "#2563eb" },
                ...(forecast ? [{ key: "forecastValue", name: "Forecast", color: "#7c3aed", dashed: true }] : []),
              ]}
            />
          )}
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="pb-2">
            <CardTitle>Breakdown by {groupBy === "none" ? "total" : groupBy}</CardTitle>
            <CardDescription>Ranked by total cost, with trend sparkline</CardDescription>
          </CardHeader>
          <CardContent>
            {loading ? (
              <LoadingChart height={240} />
            ) : !data?.groups?.length ? (
              <EmptyChart height={240} label="No cost data" description="Connect an AWS account to see cost by service, region and account." />
            ) : (
              <div className="space-y-2">
                <div className="hidden grid-cols-[1fr_110px_90px_90px_120px] gap-3 px-3 text-[11px] font-medium uppercase tracking-wide text-muted-foreground md:grid">
                  <span>Group</span>
                  <span className="text-right">Cost</span>
                  <span className="text-right">Change</span>
                  <span className="text-right">Share</span>
                  <span className="text-right">Trend</span>
                </div>
                {data.groups.map((g, i) => {
                  const serviceMeta = groupBy === "service" ? resolveAwsService(g.key) : null;
                  return (
                    <div key={g.key} className="grid grid-cols-2 items-center gap-3 rounded-lg border px-3 py-2 md:grid-cols-[1fr_110px_90px_90px_120px]">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-muted text-[11px] font-bold">{i + 1}</span>
                        {serviceMeta ? <AwsServiceIcon service={g.key} size={20} /> : null}
                        <span className="truncate text-sm font-medium">{g.key}</span>
                      </div>
                      <span className="text-right text-sm font-semibold">{fmtCurrency(g.total)}</span>
                      <span className={cn("text-right text-sm font-medium", g.changePct >= 0 ? "text-red-600" : "text-emerald-600")}>
                        {g.changePct >= 0 ? "+" : ""}
                        {g.changePct}%
                      </span>
                      <span className="text-right text-sm text-muted-foreground">{fmtPct(g.share)}</span>
                      <div className="hidden md:block">
                        <Sparkline data={g.spark} color={g.changePct >= 0 ? "#dc2626" : "#059669"} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle>Anomalies</CardTitle>
            <CardDescription>Statistical deviations in cost</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {loading ? (
              <LoadingChart height={160} />
            ) : !data?.anomalies?.length ? (
              <EmptyChart height={160} label="No anomalies" description="No statistical deviations detected." />
            ) : (
              data.anomalies.slice(0, 8).map((a, i) => (
                <div key={i} className="flex items-center justify-between rounded-lg border p-2.5">
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 truncate text-sm font-medium">
                      <AwsServiceIcon service={a.key} size={15} />
                      {a.key}
                    </p>
                    <p className="text-xs text-muted-foreground">{a.date}</p>
                  </div>
                  <Badge variant={a.severity === "high" ? "destructive" : "secondary"}>
                    {a.deviation > 0 ? "+" : ""}
                    {a.deviation}%
                  </Badge>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function SelectGroup({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: Array<{ value: string; label: string }> }) {
  return (
    <label className="flex items-center gap-1.5 rounded-md border px-2 py-1.5 text-xs text-muted-foreground">
      <span className="hidden sm:inline">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} className="cursor-pointer bg-transparent text-sm font-medium text-foreground outline-none">
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}
