"use client";

import { useEffect, useState } from "react";
import { ArrowDownRight, ArrowUpRight, CloudCog, Cpu, DollarSign, Gauge, Radio } from "lucide-react";
import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { MetricCard } from "@/components/metric-card";
import { LoadingChart, TrendChart } from "@/components/charts";
import { fmtCompact, fmtCurrency, fmtCurrencyCompact } from "@/lib/format";
import { cn } from "@/lib/utils";

interface UE {
  summary: {
    totalCostMonth: number;
    totalCalls30d: number;
    costPer1000Requests: number;
    costPerRequestCents: number;
    costPer1000Transactions: number;
    bestCustomer: string;
    worstCustomer: string;
  };
  byCustomer: Array<{
    name: string;
    costMonth: number;
    calls30d: number;
    costPer1000: number;
    costPerRequestCents: number;
    changePct: number;
    benchmark: "above" | "below" | "p50" | "p90";
  }>;
  byTransaction: Array<{ name: string; costMonth: number; calls30d: number; costPer1000: number; share: number }>;
  trend: Array<{ date: string; costPer1000: number; costPer1000Prev: number }>;
  benchmarks: { p50: number; p90: number };
}

const bmkBadge: Record<string, { label: string; cls: string }> = {
  below: { label: "Below p50", cls: "bg-emerald-500/10 text-emerald-600" },
  p50: { label: "≈ p50", cls: "bg-slate-500/10 text-slate-600" },
  above: { label: "Above p50", cls: "bg-amber-500/10 text-amber-600" },
  p90: { label: "Worst (p90)", cls: "bg-red-500/10 text-red-600" },
};

export default function UnitEconomicsPage() {
  const [data, setData] = useState<UE | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch("/api/unit-economics")
      .then((r) => r.json())
      .then(setData)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const best = data?.byCustomer.find((c) => c.name === data.summary.bestCustomer);
  const worst = data?.byCustomer.find((c) => c.name === data.summary.worstCustomer);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold tracking-tight">Unit economics</h1>
        <p className="text-sm text-muted-foreground">Cost per request, transaction and customer — the real cost of serving your API</p>
      </div>

      {!loading && data && !data.summary.totalCostMonth && !(data.trend || []).length ? (
        <div className="flex flex-col items-start gap-4 rounded-lg border border-dashed p-6 sm:flex-row sm:items-center">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <CloudCog className="h-5 w-5" />
          </div>
          <div className="flex-1 space-y-1">
            <h3 className="text-sm font-semibold">No cost data yet</h3>
            <p className="text-sm text-muted-foreground">
              Unit economics derive from customer traffic and infrastructure cost. Connect an AWS account to get cost
              data; mock and demo data are permanently disabled.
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
        <MetricCard title="Cost per 1000 requests" value={"$" + (data?.summary.costPer1000Requests ?? 0).toFixed(3)} sub="blended across customers" icon={Cpu} iconClass="bg-primary/10 text-primary" />
        <MetricCard title="Cost per request" value={"$" + (data?.summary.costPerRequestCents ?? 0).toFixed(4)} sub="marginal infrastructure cost" icon={Gauge} iconClass="bg-violet-500/10 text-violet-600" />
        <MetricCard title="Customer cloud cost" value={fmtCurrencyCompact(data?.summary.totalCostMonth || 0)} sub="attributed to customers / mo" icon={DollarSign} iconClass="bg-emerald-500/10 text-emerald-600" />
        <MetricCard title="API calls (30d)" value={fmtCompact(data?.summary.totalCalls30d || 0)} sub="across all customers" icon={Radio} iconClass="bg-cyan-500/10 text-cyan-600" />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="pb-2">
            <CardTitle>Unit cost trend</CardTitle>
            <CardDescription>Cost per 1,000 requests vs same day last period</CardDescription>
          </CardHeader>
          <CardContent>
            {!data ? <LoadingChart /> : <TrendChart data={data.trend} xKey="date" height={260} format={(v) => "$" + v.toFixed(3)} lines={[{ key: "costPer1000", name: "Cost/1k", color: "#2563eb" }, { key: "costPer1000Prev", name: "Prior", color: "#94a3b8", dashed: true }]} />}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle>Efficiency</CardTitle>
            <CardDescription>Cheapest and most expensive customers</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {best ? (
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3">
                <p className="text-xs font-medium text-muted-foreground">Best unit cost</p>
                <p className="text-lg font-bold">{best.name}</p>
                <p className="text-sm text-emerald-600">${best.costPer1000.toFixed(3)} / 1k requests</p>
                <p className="text-xs text-muted-foreground">{fmtCurrency(best.costMonth)}/mo · {fmtCompact(best.calls30d)} calls</p>
              </div>
            ) : null}
            {worst ? (
              <div className="rounded-lg border border-red-500/30 bg-red-500/5 p-3">
                <p className="text-xs font-medium text-muted-foreground">Worst unit cost</p>
                <p className="text-lg font-bold">{worst.name}</p>
                <p className="text-sm text-red-600">${worst.costPer1000.toFixed(3)} / 1k requests</p>
                <p className="text-xs text-muted-foreground">{fmtCurrency(worst.costMonth)}/mo · {fmtCompact(worst.calls30d)} calls</p>
              </div>
            ) : null}
            <p className="text-xs text-muted-foreground">
              Benchmarks across customers: p50 = ${data?.benchmarks.p50.toFixed(3)}, p90 = ${data?.benchmarks.p90.toFixed(3)} / 1k requests
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle>Cost per customer</CardTitle>
          <CardDescription>Attributed spend and unit cost, benchmarked</CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <LoadingChart height={180} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="pb-2 pr-4 font-medium">Customer</th>
                    <th className="pb-2 pr-4 text-right font-medium">Calls (30d)</th>
                    <th className="pb-2 pr-4 text-right font-medium">Cost / mo</th>
                    <th className="pb-2 pr-4 text-right font-medium">Cost / 1k req</th>
                    <th className="pb-2 pr-4 text-right font-medium">Per request</th>
                    <th className="pb-2 pr-4 text-right font-medium">Trend</th>
                    <th className="pb-2 font-medium">Benchmark</th>
                  </tr>
                </thead>
                <tbody>
                  {data?.byCustomer.map((c) => {
                    const b = bmkBadge[c.benchmark];
                    return (
                      <tr key={c.name} className="border-b border-border/60 last:border-0">
                        <td className="py-2.5 pr-4 font-medium">{c.name}</td>
                        <td className="py-2.5 pr-4 text-right text-muted-foreground">{fmtCompact(c.calls30d)}</td>
                        <td className="py-2.5 pr-4 text-right">{fmtCurrency(c.costMonth)}</td>
                        <td className="py-2.5 pr-4 text-right font-semibold">${c.costPer1000.toFixed(3)}</td>
                        <td className="py-2.5 pr-4 text-right text-muted-foreground">${c.costPerRequestCents.toFixed(4)}</td>
                        <td className="py-2.5 pr-4 text-right">
                          <span className={cn("inline-flex items-center gap-0.5 text-xs font-medium", c.changePct >= 0 ? "text-red-600" : "text-emerald-600")}>
                            {c.changePct >= 0 ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
                            {Math.abs(c.changePct)}%
                          </span>
                        </td>
                        <td className="py-2.5"><Badge className={b.cls}>{b.label}</Badge></td>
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
          <CardTitle>Cost by transaction</CardTitle>
          <CardDescription>Where serving cost concentrates across your API surface</CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <LoadingChart height={160} />
          ) : (
            <div className="space-y-3">
              {data?.byTransaction.map((t) => (
                <div key={t.name}>
                  <div className="mb-1 flex items-center justify-between text-sm">
                    <span className="font-medium">{t.name}</span>
                    <span className="text-muted-foreground">
                      <span className="font-semibold text-foreground">${t.costPer1000.toFixed(3)}</span> / 1k · {fmtCurrency(t.costMonth)}/mo · {t.share}%
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-sm bg-muted">
                    <div className="h-full bg-primary" style={{ width: t.share + "%" }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
