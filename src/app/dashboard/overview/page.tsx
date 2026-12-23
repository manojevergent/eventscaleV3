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
import { AwsServiceIcon, ProviderIcon } from "@/components/aws-service-icon";
import { DonutChart, LoadingChart, TrendChart } from "@/components/charts";
import { fmtCurrency, fmtCurrencyCompact, fmtCompact } from "@/lib/format";
import { PROVIDER_LABEL, useSelectedAccount } from "@/lib/use-account";
import Link from "next/link";
import { Landmark, Lightbulb, LineChart, Radar, Receipt, Scale, ShieldCheck, Wallet, CloudCog, type LucideIcon } from "lucide-react";

const QUICK_LINKS: Array<{ name: string; href: string; desc: string; icon: LucideIcon }> = [
  { name: "Budgets", href: "/dashboard/budgets", desc: "Burn rates & forecasts", icon: Landmark },
  { name: "Recommendations", href: "/dashboard/recommendations", desc: "Right-size & waste", icon: Lightbulb },
  { name: "Unit Economics", href: "/dashboard/unit-economics", desc: "Cost per request", icon: LineChart },
  { name: "Event Cost", href: "/dashboard/event-cost", desc: "Per-hour cost explorer", icon: Wallet },
  { name: "Cost Intelligence", href: "/dashboard/cost-insights", desc: "Heatmaps & waste", icon: Radar },
  { name: "Capacity Planner", href: "/dashboard/capacity-planner", desc: "Forecast & planning", icon: Scale },
  { name: "Billing", href: "/dashboard/billing", desc: "Metered invoicing", icon: Receipt },
  { name: "Audit", href: "/dashboard/audit", desc: "Role-based actions", icon: ShieldCheck },
];

interface CostData {
  total: number;
  previousTotal: number;
  changePct: number;
  dailyAverage: number;
  forecastNext30: number;
  series: Array<{ time: string; total: number; forecast?: number }>;
  groups: Array<{ key: string; total: number; changePct: number; share: number; spark: number[] }>;
  anomalies: Array<{ date: string; key: string; deviation: number; severity: string }>;
  accounts: Array<{ id: string; name: string; provider: string; status: string; total: number; monthlyRunRate: number }>;
}

export default function OverviewPage() {
  const { accountId } = useSelectedAccount();
  const [cost, setCost] = useState<CostData | null>(null);
  const [traffic, setTraffic] = useState<Array<{ time: string; current: number; previous: number; change: number }>>([]);
  const [events, setEvents] = useState<{ active: number; today: number; total: number }>({ active: 0, today: 0, total: 0 });

  useEffect(() => {
    let cancelled = false;
    const acctParam = accountId ? `&accountId=${encodeURIComponent(accountId)}` : "";
    const acctQuery = accountId ? `?accountId=${encodeURIComponent(accountId)}` : "";
    Promise.all([
      fetch(`/api/cost?days=30&granularity=daily&groupBy=service&forecast=1${acctParam}`).then((r) => r.json()),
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
  }, [accountId]);

  const seriesData = (cost?.series || []).map((p) => ({ ...p, forecastValue: p.forecast }));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold tracking-tight">Overview</h1>
        <p className="text-sm text-muted-foreground">Live snapshot of spend, traffic and health</p>
      </div>

      {cost && cost.total === 0 && (cost.series || []).length === 0 ? (
        <div className="flex flex-col items-start gap-4 rounded-lg border border-dashed p-6 sm:flex-row sm:items-center">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <CloudCog className="h-5 w-5" />
          </div>
          <div className="flex-1 space-y-1">
            <h3 className="text-sm font-semibold">No cloud cost data yet</h3>
            <p className="text-sm text-muted-foreground">
              Connect an AWS account to pull cost from Cost Explorer and populate cost dashboards. This build has mock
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

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-8">
        {QUICK_LINKS.map((q) => (
          <Link key={q.href} href={q.href} className="group rounded-lg border p-3 transition-colors hover:border-primary/40 hover:bg-muted/40">
            <q.icon className="h-4 w-4 text-primary" />
            <p className="mt-1.5 truncate text-sm font-semibold group-hover:text-primary">{q.name}</p>
            <p className="truncate text-[11px] text-muted-foreground">{q.desc}</p>
          </Link>
        ))}
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard
          title="Cloud Spend (30d)"
          value={fmtCurrencyCompact(cost?.total || 0)}
          delta={cost ? cost.changePct : null}
          invertDelta
          sub="vs previous 30d"
          icon={DollarSign}
          spark={cost?.series?.filter((p) => p.forecast == null).map((p) => p.total)}
        />
        <MetricCard
          title="Forecast (next 30d)"
          value={fmtCurrencyCompact(cost?.forecastNext30 || 0)}
          delta={cost ? Math.round(((cost.forecastNext30 - cost.total) / (cost.total || 1)) * 100) : null}
          invertDelta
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
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="pb-2">
            <CardTitle>Spend trend</CardTitle>
            <CardDescription>Amortized cost, daily · dashed line is forecast</CardDescription>
          </CardHeader>
          <CardContent>
            {!cost ? (
              <LoadingChart />
            ) : (
              <TrendChart
                data={seriesData}
                xKey="time"
                height={300}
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
          <CardHeader className="pb-2">
            <CardTitle>Spend by service</CardTitle>
            <CardDescription>Share of 30-day cost</CardDescription>
          </CardHeader>
          <CardContent>
            {!cost ? (
              <LoadingChart />
            ) : (
              <DonutChart data={cost.groups.map((g) => ({ name: g.key, value: g.total }))} />
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-primary" /> API traffic
            </CardTitle>
            <CardDescription>Calls per minute, last 7 days</CardDescription>
          </CardHeader>
          <CardContent>
            {!traffic.length ? <LoadingChart /> : <TrendChart data={traffic} xKey="time" height={260} format={fmtCompact} lines={[{ key: "current", name: "Calls/min", color: "#0891b2" }]} />}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-500" /> Cost anomalies
            </CardTitle>
            <CardDescription>Detected over the last 30 days</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {!cost ? (
              <LoadingChart height={160} />
            ) : cost.anomalies.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">No significant anomalies detected</p>
            ) : (
              cost.anomalies.slice(0, 6).map((a, i) => (
                <div key={i} className="flex items-center justify-between rounded-lg border p-2.5">
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 truncate text-sm font-medium">
                      <AwsServiceIcon service={a.key} size={15} />
                      {a.key}
                    </p>
                    <p className="text-xs text-muted-foreground">{a.date}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={a.deviation > 0 ? "text-sm font-semibold text-red-600" : "text-sm font-semibold text-emerald-600"}>
                      {a.deviation > 0 ? "+" : ""}
                      {a.deviation}%
                    </span>
                    <Badge variant={a.severity === "high" ? "destructive" : "secondary"}>{a.severity}</Badge>
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2">
            <Radio className="h-4 w-4 text-primary" /> Accounts
          </CardTitle>
          <CardDescription>Connected providers and sync status</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {(cost?.accounts || []).map((a) => (
              <div key={a.id} className="rounded-lg border p-3">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-semibold">{a.name}</p>
                  <Badge variant={a.status === "error" ? "destructive" : a.status === "connected" ? "default" : "secondary"}>
                    {a.status}
                  </Badge>
                </div>
                <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <ProviderIcon provider={a.provider} size={15} />
                  <span>{PROVIDER_LABEL[a.provider] || a.provider} · run rate {fmtCurrency(a.monthlyRunRate)}/mo</span>
                </p>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
