"use client";

import { useEffect, useState } from "react";
import { ChartSpline, CloudCog, TrendingUp, TriangleAlert, Users } from "lucide-react";
import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { MetricCard } from "@/components/metric-card";
import { LoadingChart, LineChartCard, TrendChart } from "@/components/charts";
import { fmtCurrencyCompact, fmtCompact, fmtPct } from "@/lib/format";
import { useSelectedAccount } from "@/lib/use-account";

interface TrendsData {
  horizonDays: number;
  growth: number;
  cost: {
    series: Array<{ time: string; total: number; forecast?: number }>;
  };
  costs: Array<{ date: string; cost: number; provider: string }>;
  traffic: Array<{ customer: string; callsPerMin: number; latencyMs: number }>;
  anomalies: Array<{ date: string; cost: number; deviationPct: number; direction: "up" | "down" }>;
}

export default function TrendsPage() {
  const { accountId } = useSelectedAccount();
  const [data, setData] = useState<TrendsData | null>(null);

  useEffect(() => {
    let cancelled = false;
    const days = 30;
    fetch("/api/trends?days=" + days + (accountId ? "&accountId=" + encodeURIComponent(accountId) : ""))
      .then((r) => r.json())
      .then((json) => !cancelled && setData(json))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  const seriesData = (data?.cost?.series || []).map((p) => ({ ...p, forecastValue: p.forecast }));

  const totalCost = (data?.costs || []).reduce((a, c) => a + c.cost, 0);
  const peakDay = (data?.costs || []).reduce((a, c) => (c.cost > a.cost ? c : a), { cost: 0, date: "" });

  // Stack per-provider daily series.
  const providers = Array.from(new Set((data?.costs || []).map((c) => c.provider)));
  const stacked = (() => {
    const byDate: Record<string, Record<string, number | string>> = {};
    for (const c of data?.costs || []) {
      byDate[c.date] = byDate[c.date] || { date: c.date };
      byDate[c.date][c.provider] = c.cost;
    }
    return Object.values(byDate);
  })();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold tracking-tight">Trends &amp; Forecasts</h1>
        <p className="text-sm text-muted-foreground">Growth, anomaly detection and projected spend</p>
      </div>

      {data && totalCost === 0 && !(data.cost?.series || []).length ? (
        <div className="flex flex-col items-start gap-4 rounded-lg border border-dashed p-6 sm:flex-row sm:items-center">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <CloudCog className="h-5 w-5" />
          </div>
          <div className="flex-1 space-y-1">
            <h3 className="text-sm font-semibold">No cloud cost data yet</h3>
            <p className="text-sm text-muted-foreground">
              Connect an AWS account to pull cost from Cost Explorer and populate trends. This build has mock and demo
              data permanently disabled.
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
        <MetricCard title="30d spend" value={fmtCurrencyCompact(totalCost)} delta={null} sub="all providers" icon={ChartSpline} spark={data?.costs?.slice(0, 30).map((c) => c.cost)} />
        <MetricCard title="Last-day change" value={fmtCurrencyCompact(data?.growth || 0)} delta={data ? Math.round((data.growth / Math.max(1, (data.cost.series[data.cost.series.length - 2]?.total || 1))) * 100) : null} invertDelta sub="day-over-day" icon={TrendingUp} iconClass="bg-emerald-500/10 text-emerald-600" />
        <MetricCard title="Peak day" value={peakDay.cost ? fmtCurrencyCompact(peakDay.cost) : "—"} delta={null} sub={peakDay.date || "no data"} icon={TrendingUp} iconClass="bg-amber-500/10 text-amber-600" />
        <MetricCard title="Anomalies flagged" value={data ? String(data.anomalies.length) : "—"} delta={null} sub="last 30 days" icon={TriangleAlert} iconClass="bg-red-500/10 text-red-600" />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="pb-2">
            <CardTitle>Actual vs forecast</CardTitle>
            <CardDescription>Daily cost with 30-day projection</CardDescription>
          </CardHeader>
          <CardContent>
            {!data ? (
              <LoadingChart />
            ) : (
              <TrendChart data={seriesData} xKey="time" height={300} format={fmtCurrencyCompact} lines={[{ key: "total", name: "Actual", color: "#2563eb" }, { key: "forecastValue", name: "Forecast", color: "#7c3aed", dashed: true }]} />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle>Customer traffic</CardTitle>
            <CardDescription>Calls per minute per customer</CardDescription>
          </CardHeader>
          <CardContent>
            {!data ? (
              <LoadingChart />
            ) : (
              <LineChartCard data={(data.traffic || []).map((t) => ({ name: t.customer, calls: t.callsPerMin }))} xKey="name" height={300} format={fmtCompact} lines={[{ key: "calls", name: "Calls/min", color: "#0891b2" }]} />
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle>Spend by provider</CardTitle>
            <CardDescription>Daily stacked cost across AWS, GCP, New Relic</CardDescription>
          </CardHeader>
          <CardContent>
            {!data ? (
              <LoadingChart />
            ) : (
              <TrendChart data={stacked} xKey="date" height={260} format={fmtCurrencyCompact} lines={providers.map((p, i) => ({ key: p, name: p, color: ["#f0a500", "#4285f4", "#1c9f5a"][i % 3] }))} />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2">
              <TriangleAlert className="h-4 w-4 text-amber-500" /> Anomaly timeline
            </CardTitle>
            <CardDescription>Days flagged by statistical deviation</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {!data ? (
              <LoadingChart height={120} />
            ) : data.anomalies.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">No anomalies detected in the last 30 days.</p>
            ) : (
              data.anomalies.map((a, i) => (
                <div key={i} className="flex items-center justify-between rounded-lg border p-3">
                  <div className="flex items-center gap-3">
                    <span className={a.direction === "up" ? "text-red-600" : "text-emerald-600"}>{a.direction === "up" ? "▲" : "▼"}</span>
                    <div>
                      <p className="text-sm font-medium">{a.date}</p>
                      <p className="text-xs text-muted-foreground">cost {fmtCurrencyCompact(a.cost)}</p>
                    </div>
                  </div>
                  <Badge variant={a.direction === "up" ? "destructive" : "secondary"}>
                    {a.deviationPct > 0 ? "+" : ""}
                    {fmtPct(a.deviationPct, 0)}
                  </Badge>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2">
            <Users className="h-4 w-4 text-primary" /> Traffic &amp; latency by customer
          </CardTitle>
          <CardDescription>30-day rolling usage profile</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                  <th className="px-4 py-2 font-medium">Customer</th>
                  <th className="px-4 py-2 text-right font-medium">Calls/min</th>
                  <th className="px-4 py-2 text-right font-medium">Avg latency</th>
                </tr>
              </thead>
              <tbody>
                {data && (data.traffic || []).length === 0 ? (
                  <tr>
                    <td colSpan={3} className="px-4 py-8 text-center text-sm text-muted-foreground">
                      No API traffic data yet. Connect New Relic under Settings and sync traffic.
                    </td>
                  </tr>
                ) : null}
                {(data?.traffic || []).map((t) => (
                  <tr key={t.customer} className="border-b">
                    <td className="px-4 py-2 font-medium">{t.customer}</td>
                    <td className="px-4 py-2 text-right font-semibold">{fmtCompact(t.callsPerMin)}</td>
                    <td className="px-4 py-2 text-right text-muted-foreground">{t.latencyMs} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
