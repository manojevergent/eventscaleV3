"use client";

import { useCallback, useEffect, useState } from "react";
import { CloudCog, DollarSign, Download, Sparkles, TrendingUp, CalendarDays } from "lucide-react";
import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { MetricCard } from "@/components/metric-card";
import { EmptyChart, LoadingChart, TrendChart } from "@/components/charts";
import { SetTitle } from "@/components/set-title";
import { fmtCurrency, fmtCurrencyCompact, fmtPct } from "@/lib/format";
import { downloadCsv } from "@/lib/csv";
import { useSelectedAccount } from "@/lib/use-account";
import { useTimeTravel } from "@/lib/use-time-travel";
import { TimePicker } from "@/components/time-picker";
import { RegionCustomerDrilldown } from "@/components/region-customer-drilldown";
import { cn } from "@/lib/utils";

interface CostData {
  meta?: { dataAsOf?: string | null };
  total: number;
  previousTotal: number;
  changePct: number | null;
  dailyAverage: number;
  forecastNext30: number;
  series: Array<{ time: string; total: number; previous: number; change: number | null; forecast?: number }>;
  groups: Array<{ key: string; total: number; changePct: number | null; share: number; spark: number[] }>;
  anomalies: Array<{ date: string; key: string; deviation: number; severity: string }>;
  accounts?: Array<{ id: string; name: string; provider: string; total: number; monthlyRunRate: number }>;
}

const DAY_OPTS = [7, 30, 60, 90];
// Team/Environment grouping and the Unblended metric aren't backed by real
// data yet (the ledger has no team/env dimension and only ever stores
// AmortizedCost) — hidden here rather than silently returning misleading
// numbers. Re-add once those dimensions are actually ingested.
const GROUP_OPTS = [
  { value: "service", label: "Service" },
  { value: "region", label: "Region" },
  { value: "account", label: "Account" },
  { value: "none", label: "None" },
];
const GRAN_OPTS = [
  { value: "daily", label: "Daily" },
  { value: "hourly", label: "Hourly" },
];
const METRIC_OPTS = [
  { value: "amortized", label: "Amortized" },
];

export default function CostPage() {
  const { accountId } = useSelectedAccount();
  const globalTime = useTimeTravel();
  const [days, setDays] = useState(30);

  useEffect(() => {
    if (globalTime.days) setDays(globalTime.days);
  }, [globalTime.days]);

  const [granularity, setGranularity] = useState("daily");
  const [groupBy, setGroupBy] = useState("service");
  const [metric, setMetric] = useState("amortized");
  const [forecast, setForecast] = useState(true);
  const [data, setData] = useState<CostData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    const q = new URLSearchParams({
      granularity,
      groupBy,
      metric,
      forecast: forecast ? "1" : "0",
    });
    if (globalTime.range === "custom" && globalTime.from && globalTime.to) {
      q.set("from", globalTime.from);
      q.set("to", globalTime.to);
    } else {
      q.set("days", String(globalTime.days || days));
    }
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
  }, [accountId, globalTime.range, globalTime.from, globalTime.to, globalTime.days, days, granularity, groupBy, metric, forecast]);

  useEffect(() => {
    load();
  }, [load]);

  const seriesData = (data?.series || []).map((p) => ({ ...p, forecastValue: p.forecast }));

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
      {!error && data?.meta?.dataAsOf ? (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Showing data as of <strong>{data.meta.dataAsOf}</strong> — AWS Cost Explorer sync failed (session token may be expired). Update credentials in{" "}
          <a href="/dashboard/integrations" className="underline">Integrations</a>.
        </p>
      ) : null}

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
        <MetricCard title="Total spend" value={fmtCurrencyCompact(data?.total || 0)} delta={data?.changePct != null ? Math.abs(data.changePct) : null} sub={`last ${days} days`} icon={DollarSign} spark={data?.series.filter((p) => p.forecast == null).map((p) => p.total)} />
        <MetricCard title="Daily average" value={fmtCurrencyCompact(data?.dailyAverage || 0)} delta={null} sub="amortized, per day" icon={CalendarDays} iconClass="bg-cyan-500/10 text-cyan-600" />
        <MetricCard title="Forecast next 30d" value={fmtCurrencyCompact(data?.forecastNext30 || 0)} delta={data ? Math.round(((data.forecastNext30 - data.total) / (data.total || 1)) * 100) : null} sub="projected run" icon={TrendingUp} iconClass="bg-violet-500/10 text-violet-600" />
        <MetricCard title="Top service" value={data?.groups?.[0]?.key || "—"} delta={data?.groups?.[0]?.changePct != null ? Math.abs(data.groups[0].changePct) : null} sub={data?.groups?.[0] ? fmtCurrency(data.groups[0].total) + " total" : "no data"} icon={Sparkles} iconClass="bg-amber-500/10 text-amber-600" />
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle>Spend over time</CardTitle>
          <CardDescription>
            {metric} cost, {granularity} · dashed line is forecast
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <LoadingChart height={320} />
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
          <CardHeader className="p-4 pb-2">
            <CardTitle className="text-sm font-semibold">Breakdown by {groupBy === "none" ? "total" : groupBy}</CardTitle>
            <CardDescription className="text-[11px]">
              Ranked by total cost · {data?.groups?.length || 0} groups · total {fmtCurrency(data?.total || 0)}
            </CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            {loading ? (
              <LoadingChart height={240} />
            ) : !data?.groups?.length ? (
              <EmptyChart height={240} label="No cost data" description="Connect an AWS account to see cost by service, region and account." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b bg-muted/30 text-left text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      <th className="px-4 py-2 w-10 text-center">#</th>
                      <th className="px-4 py-2">{groupBy === "none" ? "Group" : groupBy}</th>
                      <th className="px-4 py-2 text-right">Cost</th>
                      <th className="px-4 py-2 text-right">Change</th>
                      <th className="px-4 py-2 text-right">Share</th>
                      <th className="px-4 py-2 text-right">Avg / day</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {data.groups.map((g, i) => (
                      <tr key={g.key} className="transition-colors hover:bg-muted/30">
                        <td className="px-4 py-2 text-center">
                          <span className="inline-flex h-5 w-5 items-center justify-center rounded bg-muted text-[10px] font-bold text-muted-foreground">
                            {i + 1}
                          </span>
                        </td>
                        <td className="max-w-[280px] px-4 py-2">
                          <span className="block truncate font-medium text-foreground" title={g.key}>
                            {g.key}
                          </span>
                        </td>
                        <td className="px-4 py-2 text-right font-mono font-bold text-foreground">
                          {fmtCurrency(g.total)}
                        </td>
                        <td
                          className={cn(
                            "px-4 py-2 text-right font-mono font-semibold",
                            g.changePct == null ? "text-muted-foreground" : g.changePct > 0 ? "text-red-600" : g.changePct < 0 ? "text-emerald-600" : "text-muted-foreground"
                          )}
                          title={g.changePct == null ? "Previous-period cost too small to compute a meaningful % change" : undefined}
                        >
                          {g.changePct == null ? "—" : (g.changePct > 0 ? "+" : "") + fmtPct(g.changePct)}
                        </td>
                        <td className="px-4 py-2 text-right font-mono text-muted-foreground">
                          {fmtPct(g.share)}
                        </td>
                        <td className="px-4 py-2 text-right font-mono text-muted-foreground">
                          {fmtCurrency(g.total / Math.max(1, data?.series?.length || 1))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 bg-muted/20 font-semibold">
                      <td className="px-4 py-2" />
                      <td className="px-4 py-2 text-xs uppercase tracking-wide text-muted-foreground">Total</td>
                      <td className="px-4 py-2 text-right font-mono font-bold text-foreground">{fmtCurrency(data?.total || 0)}</td>
                      <td className={cn("px-4 py-2 text-right font-mono", (data?.changePct ?? 0) > 0 ? "text-red-600" : (data?.changePct ?? 0) < 0 ? "text-emerald-600" : "text-muted-foreground")}>
                        {data?.changePct == null ? "—" : (data.changePct > 0 ? "+" : "") + fmtPct(data.changePct)}
                      </td>
                      <td className="px-4 py-2 text-right font-mono text-muted-foreground">100%</td>
                      <td className="px-4 py-2 text-right font-mono text-muted-foreground">{fmtCurrency(data?.dailyAverage || 0)}</td>
                    </tr>
                  </tfoot>
                </table>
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
                  <div>
                    <p className="text-sm font-medium">{a.key}</p>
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

      {/* 3-Level Region -> Customer -> Hourly Cost Drill-down */}
      <div className="pt-2">
        <RegionCustomerDrilldown />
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
