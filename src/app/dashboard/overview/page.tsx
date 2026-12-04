"use client";

import { useEffect, useState } from "react";
import {
  Activity,
  CalendarClock,
  DollarSign,
  Radio,
  TrendingUp,
  AlertTriangle,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { MetricCard } from "@/components/metric-card";
import { DonutChart, LoadingChart, TrendChart } from "@/components/charts";
import { fmtCurrency, fmtCurrencyCompact, fmtCompact } from "@/lib/format";
import { PROVIDER_LABEL, useSelectedAccount } from "@/lib/use-account";
import { useTimeTravel } from "@/lib/use-time-travel";
import { TimePicker } from "@/components/time-picker";
import Link from "next/link";
import { Landmark, Lightbulb, LineChart, Radar, Receipt, Scale, ShieldCheck, Wallet, CloudCog, type LucideIcon } from "lucide-react";

const QUICK_LINKS: Array<{ name: string; href: string; desc: string; icon: LucideIcon }> = [
  { name: "Budgets", href: "/dashboard/budgets", desc: "Burn rates & forecasts", icon: Landmark },
  { name: "Recommendations", href: "/dashboard/recommendations", desc: "Right-size & waste", icon: Lightbulb },
  { name: "Unit Economics", href: "/dashboard/unit-economics", desc: "Cost per request", icon: LineChart },
  { name: "Event Cost", href: "/dashboard/event-cost", desc: "Per-hour explorer", icon: Wallet },
  { name: "Cost Intelligence", href: "/dashboard/cost-insights", desc: "Heatmaps & waste", icon: Radar },
  { name: "Capacity Planner", href: "/dashboard/capacity-planner", desc: "Forecast & planning", icon: Scale },
  { name: "Billing", href: "/dashboard/billing", desc: "Metered invoicing", icon: Receipt },
  { name: "Audit", href: "/dashboard/audit", desc: "Role-based actions", icon: ShieldCheck },
];

interface CostData {
  total: number;
  previousTotal: number;
  changePct: number | null;
  dailyAverage: number;
  forecastNext30: number;
  series: Array<{ time: string; total: number; forecast?: number }>;
  groups: Array<{ key: string; total: number; changePct: number | null; share: number; spark: number[] }>;
  anomalies: Array<{ date: string; key: string; deviation: number; severity: string }>;
  accounts: Array<{ id: string; name: string; provider: string; status: string; total: number; monthlyRunRate: number }>;
}

export default function OverviewPage() {
  const { accountId } = useSelectedAccount();
  const globalTime = useTimeTravel();
  const [cost, setCost] = useState<CostData | null>(null);
  const [traffic, setTraffic] = useState<Array<{ time: string; current: number; previous: number; change: number }>>([]);
  const [events, setEvents] = useState<{ active: number; today: number; total: number }>({ active: 0, today: 0, total: 0 });

  useEffect(() => {
    let cancelled = false;
    const acctParam = accountId ? `&accountId=${encodeURIComponent(accountId)}` : "";
    const acctQuery = accountId ? `?accountId=${encodeURIComponent(accountId)}` : "";

    const costQuery = globalTime.range === "custom" && globalTime.from && globalTime.to
      ? `from=${globalTime.from}&to=${globalTime.to}`
      : `days=${globalTime.days || 30}`;

    Promise.all([
      fetch(`/api/cost?${costQuery}&granularity=daily&groupBy=service&forecast=1${acctParam}`).then((r) => r.json()),
      fetch(`/api/metrics?metric=requests&period=7d${acctParam}`).then((r) => r.json()),
      fetch(`/api/events${acctQuery}`).then((r) => r.json()),
    ])
      .then(([c, t, e]) => {
        if (cancelled) return;
        setCost(c);
        setTraffic(t.series || []);
        const evs = e.events || [];
        const now = new Date();
        setEvents({
          total: evs.length,
          active: evs.filter((x: { status: string; startedAt: string }) => x.status === "active").length,
          today: evs.filter((x: { status: string; startedAt: string }) => new Date(x.startedAt).toDateString() === now.toDateString()).length,
        });
      })
      .catch(() => {})
      .finally(() => (cancelled = true));

    return () => {
      cancelled = true;
    };
  }, [accountId, globalTime.range, globalTime.from, globalTime.to, globalTime.days]);

  const seriesData = (cost?.series || []).map((p) => ({ ...p, forecastValue: p.forecast }));
  const timeframeLabel = globalTime.range === "custom" ? `${globalTime.from} – ${globalTime.to}` : globalTime.label;
  const daysSpan = globalTime.days || 30;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-1 border-b">
        <div>
          <h1 className="text-lg font-bold tracking-tight">Overview</h1>
          <p className="text-xs text-muted-foreground">Live snapshot of spend, traffic and health</p>
        </div>
      </div>

      {cost && cost.total === 0 && (cost.series || []).length === 0 ? (
        <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed p-4 sm:flex-row sm:items-center">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <CloudCog className="h-4 w-4" />
          </div>
          <div className="flex-1 space-y-0.5">
            <h3 className="text-xs font-semibold">No cloud cost data yet</h3>
            <p className="text-xs text-muted-foreground">
              Connect an AWS account to pull cost from Cost Explorer and populate cost dashboards.
            </p>
          </div>
          <Link
            href="/dashboard/settings"
            className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            <CloudCog className="h-3.5 w-3.5" /> Add AWS account
          </Link>
        </div>
      ) : null}

      {/* Compact Quick Links Grid */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-8">
        {QUICK_LINKS.map((q) => (
          <Link
            key={q.href}
            href={q.href}
            className="group rounded-lg border bg-card p-2 transition-all hover:border-primary/40 hover:bg-muted/30 shadow-xs"
          >
            <q.icon className="h-3.5 w-3.5 text-primary" />
            <p className="mt-1 truncate text-xs font-semibold text-foreground group-hover:text-primary">{q.name}</p>
            <p className="truncate text-[10px] text-muted-foreground">{q.desc}</p>
          </Link>
        ))}
      </div>

      {/* Compact KPI Metric Cards */}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard
          title={`Cloud Spend (${timeframeLabel})`}
          value={fmtCurrencyCompact(cost?.total || 0)}
          delta={cost?.changePct != null ? Math.abs(cost.changePct) : null}
          sub={`vs previous ${daysSpan}d`}
          icon={DollarSign}
          spark={cost?.series?.filter((p) => p.forecast == null).map((p) => p.total)}
        />
        <MetricCard
          title={`Forecast (${daysSpan}d)`}
          value={fmtCurrencyCompact(cost?.forecastNext30 || 0)}
          delta={cost ? Math.round(((cost.forecastNext30 - cost.total) / (cost.total || 1)) * 100) : null}
          sub="projected run"
          icon={TrendingUp}
          iconClass="bg-violet-500/10 text-violet-600"
        />
        <MetricCard
          title="Active Events"
          value={String(events.active)}
          delta={null}
          sub={events.today + " started today"}
          icon={CalendarClock}
          iconClass="bg-amber-500/10 text-amber-600"
        />
        <MetricCard
          title="Daily Average"
          value={fmtCurrencyCompact(cost?.dailyAverage || 0)}
          delta={null}
          sub="current run rate"
          icon={Activity}
          iconClass="bg-cyan-500/10 text-cyan-600"
        />
      </div>

      {/* Compact Spend Trend & By Service Section */}
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="p-3 pb-1">
            <CardTitle className="text-sm font-semibold">Spend Trend</CardTitle>
            <CardDescription className="text-[11px]">
              Amortized cost ({timeframeLabel}) · dashed line is forecast
            </CardDescription>
          </CardHeader>
          <CardContent className="p-3 pt-0">
            {!cost ? (
              <LoadingChart height={220} />
            ) : (
              <TrendChart
                data={seriesData}
                xKey="time"
                height={220}
                format={fmtCurrencyCompact}
                lines={[
                  { key: "total", name: "Spend", color: "#2563eb" },
                  { key: "forecastValue", name: "Forecast", color: "#7c3aed", dashed: true },
                ]}
              />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="p-3 pb-1">
            <CardTitle className="text-sm font-semibold">Spend by Service</CardTitle>
            <CardDescription className="text-[11px]">Share of {timeframeLabel} cost</CardDescription>
          </CardHeader>
          <CardContent className="p-3 pt-0">
            {!cost ? (
              <LoadingChart height={220} />
            ) : (
              <DonutChart data={cost.groups.map((g) => ({ name: g.key, value: g.total }))} height={180} />
            )}
          </CardContent>
        </Card>
      </div>

      {/* Compact API Traffic & Anomalies Section */}
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="p-3 pb-1">
            <CardTitle className="text-sm font-semibold flex items-center gap-1.5">
              <Activity className="h-3.5 w-3.5 text-primary" /> API Traffic
            </CardTitle>
            <CardDescription className="text-[11px]">Calls per minute, last 7 days</CardDescription>
          </CardHeader>
          <CardContent className="p-3 pt-0">
            {!traffic.length ? (
              <LoadingChart height={200} />
            ) : (
              <TrendChart data={traffic} xKey="time" height={200} format={fmtCompact} lines={[{ key: "current", name: "Calls/min", color: "#0891b2" }]} />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="p-3 pb-1">
            <CardTitle className="text-sm font-semibold flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-500" /> Cost Anomalies
            </CardTitle>
            <CardDescription className="text-[11px]">Detected over {timeframeLabel}</CardDescription>
          </CardHeader>
          <CardContent className="p-3 space-y-2">
            {!cost ? (
              <LoadingChart height={140} />
            ) : cost.anomalies.length === 0 ? (
              <p className="py-6 text-center text-xs text-muted-foreground">No significant anomalies detected</p>
            ) : (
              cost.anomalies.slice(0, 5).map((a, i) => (
                <div key={i} className="flex items-center justify-between rounded-md border p-2 text-xs">
                  <div>
                    <p className="font-medium text-foreground truncate max-w-[140px]">{a.key}</p>
                    <p className="text-[10px] text-muted-foreground">{a.date}</p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className={a.deviation > 0 ? "font-mono font-semibold text-red-600 text-xs" : "font-mono font-semibold text-emerald-600 text-xs"}>
                      {a.deviation > 0 ? "+" : ""}
                      {a.deviation}%
                    </span>
                    <Badge variant={a.severity === "high" ? "destructive" : "secondary"} className="text-[10px] px-1 py-0">
                      {a.severity}
                    </Badge>
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      {/* Compact Accounts Section */}
      <Card>
        <CardHeader className="p-3 pb-1">
          <CardTitle className="text-sm font-semibold flex items-center gap-1.5">
            <Radio className="h-3.5 w-3.5 text-primary" /> Connected Provider Accounts
          </CardTitle>
          <CardDescription className="text-[11px]">Provider connection & sync status</CardDescription>
        </CardHeader>
        <CardContent className="p-3">
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {(cost?.accounts || []).map((a) => (
              <div key={a.id} className="rounded-md border p-2.5 bg-card text-xs">
                <div className="flex items-center justify-between">
                  <p className="font-semibold text-foreground truncate max-w-[180px]">{a.name}</p>
                  <Badge variant={a.status === "error" ? "destructive" : a.status === "connected" ? "default" : "secondary"} className="text-[10px] px-1.5 py-0">
                    {a.status}
                  </Badge>
                </div>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {PROVIDER_LABEL[a.provider] || a.provider} · run rate {fmtCurrency(a.monthlyRunRate)}/mo
                </p>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
