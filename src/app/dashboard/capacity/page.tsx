"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CalendarClock,
  Gauge,
  Layers,
  Scale,
  Server,
  TrendingUp,
  Zap,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { MetricCard } from "@/components/metric-card";
import { BarsChart, LoadingChart, TrendChart } from "@/components/charts";
import { fmtCurrency } from "@/lib/format";
import { cn } from "@/lib/utils";

interface ScalePlan {
  assetKey: string;
  name: string;
  service: string;
  region: string;
  provider: string;
  currentUtilization: number;
  peakUtilization: number;
  headroom: number;
  eventLoad: number;
  action: "scale-out" | "resize-up" | "add-replica" | "right-size";
  detail: string;
  drivingEvents: string[];
  hasTelemetry: boolean;
  currentCost: number;
  projectedCost: number;
  estImpact: number;
  risk: "warning" | "critical";
}

interface CapacityAsset {
  key: string;
  name: string;
  service: string;
  region: string;
  provider: string;
  utilization: number;
  headroom: number;
  peak30d: number;
  cost30d: number;
  risk: "healthy" | "warning" | "critical";
  events: string[];
}

interface CapacityEvent {
  summary: string;
  customer: string;
  region: string;
  startsAt: string;
  expectedTraffic: number;
}

interface CapacityData {
  summary: {
    avgUtilization: number;
    avgHeadroom: number;
    assets: number;
    atRisk: number;
    critical: number;
    projectedPeak: number;
    forecast30d: number;
    currentCost: number;
    projectedCost: number;
  };
  forecast: Array<{ time: string; utilization: number; headroom: number; peak?: number }>;
  byService: Array<{ key: string; avgUtilization: number; atRisk: number; count: number }>;
  assets: CapacityAsset[];
  plans: ScalePlan[];
  events: CapacityEvent[];
}

const RISK: Record<string, { label: string; cls: "default" | "secondary" | "destructive" | "outline" }> = {
  healthy: { label: "Healthy", cls: "secondary" },
  warning: { label: "Watch", cls: "default" },
  critical: { label: "Critical", cls: "destructive" },
};

const ACTION_LABEL: Record<string, string> = {
  "scale-out": "Scale out",
  "resize-up": "Resize up",
  "add-replica": "Add replica",
  "right-size": "Right-size",
};

const ACTION_EXPLAIN: Record<string, string> = {
  "scale-out": "Add more instances of this asset so the projected peak load is shared horizontally across a larger fleet.",
  "resize-up": "Move to a larger instance size so a single instance can carry the projected peak.",
  "add-replica": "Add a read replica and offload read traffic to it during the event window.",
  "right-size": "Adjust capacity to match the observed workload.",
};

function fmtTraffic(n: number) {
  if (n >= 1000000) return (n / 1000000).toFixed(1) + "M";
  if (n >= 1000) return Math.round(n / 1000) + "k";
  return String(n);
}

export default function CapacityPage() {
  const [data, setData] = useState<CapacityData | null>(null);
  const [region, setRegion] = useState("all");
  const [plan, setPlan] = useState<ScalePlan | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/capacity")
      .then((r) => r.json())
      .then((json) => !cancelled && setData(json))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const regions = useMemo(() => (data ? Array.from(new Set(data.assets.map((a) => a.region))).sort() : []), [data]);

  const shownAssets = useMemo(() => {
    if (!data) return [];
    return region === "all" ? data.assets : data.assets.filter((a) => a.region === region);
  }, [data, region]);

  if (!data) {
    return (
      <div className="space-y-6">
        <h1 className="text-xl font-bold tracking-tight">Capacity Planning</h1>
        <Card>
          <CardContent>
            <LoadingChart height={300} label="Forecasting fleet capacity…" />
          </CardContent>
        </Card>
      </div>
    );
  }

  const s = data.summary;
  const costDelta = Math.max(0, s.projectedCost - s.currentCost);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold tracking-tight">Capacity Planning</h1>
        <p className="text-sm text-muted-foreground">
          Forecast utilization from real asset data + Google Calendar traffic expectations, then scale ahead of the peak.
        </p>
      </div>

      <div className="grid gap-4 grid-cols-2 xl:grid-cols-4">
        <MetricCard title="Avg utilization" value={s.avgUtilization + "%"} sub="fleet, 30d forecast" icon={Gauge} iconClass="bg-blue-500/10 text-blue-600" />
        <MetricCard title="Avg headroom" value={s.avgHeadroom + "%"} sub="below peak ceiling" icon={Layers} iconClass="bg-emerald-500/10 text-emerald-600" />
        <MetricCard title="At risk" value={String(s.atRisk)} sub={s.critical + " critical"} icon={AlertTriangle} iconClass="bg-amber-500/10 text-amber-600" />
        <MetricCard title="Projected peak" value={s.projectedPeak + "%"} sub="in next 30 days" icon={TrendingUp} iconClass="bg-red-500/10 text-red-600" />
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-primary" /> Fleet utilization forecast
          </CardTitle>
          <CardDescription>
            30-day projection; <b>peak</b> markers align with scheduled calendar events that push traffic.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <TrendChart
            data={data.forecast}
            height={260}
            lines={[
              { key: "utilization", name: "Utilization", color: "#2563eb" },
              { key: "headroom", name: "Headroom", color: "#059669" },
              { key: "peak", name: "Projected peak", color: "#dc2626", dashed: true },
            ]}
            format={(v) => v + "%"}
          />
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle>Utilization by service</CardTitle>
            <CardDescription>Which workloads are closest to saturation</CardDescription>
          </CardHeader>
          <CardContent>
            <BarsChart data={data.byService} xKey="key" yKey="avgUtilization" name="Avg utilization" height={220} format={(v) => v + "%"} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2">
              <CalendarClock className="h-4 w-4 text-primary" /> Scheduled events driving load
            </CardTitle>
            <CardDescription>From Google Calendar sync — these push the forecast</CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                    <th className="px-4 py-2 font-medium">Event</th>
                    <th className="px-4 py-2 font-medium">Customer</th>
                    <th className="px-4 py-2 font-medium">Region</th>
                    <th className="px-4 py-2 text-right font-medium">Expected traffic</th>
                  </tr>
                </thead>
                <tbody>
                  {data.events.slice(0, 6).map((e, i) => (
                    <tr key={i} className="border-b hover:bg-muted/40">
                      <td className="px-4 py-2 font-medium">{e.summary}</td>
                      <td className="px-4 py-2 text-muted-foreground">{e.customer}</td>
                      <td className="px-4 py-2 text-muted-foreground">{e.region}</td>
                      <td className="px-4 py-2 text-right font-semibold">{fmtTraffic(e.expectedTraffic)} /min</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex flex-col gap-3 space-y-0 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Server className="h-4 w-4 text-primary" /> Assets by headroom
            </CardTitle>
            <CardDescription>Headroom = room to peak before the 100% ceiling</CardDescription>
          </div>
          <div className="flex items-center gap-1.5">
            {["all", ...regions].map((r) => (
              <button
                key={r}
                onClick={() => setRegion(r)}
                className={cn(
                  "cursor-pointer rounded-md border px-3 py-1.5 text-xs font-medium capitalize transition-colors",
                  region === r ? "border-primary/40 bg-primary/10 text-primary" : "text-muted-foreground"
                )}
              >
                {r}
              </button>
            ))}
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                  <th className="px-4 py-2 font-medium">Asset</th>
                  <th className="px-4 py-2 font-medium">Service</th>
                  <th className="px-4 py-2 font-medium">Region</th>
                  <th className="px-4 py-2 text-right font-medium">Utilization</th>
                  <th className="px-4 py-2 text-right font-medium">Headroom</th>
                  <th className="px-4 py-2 text-right font-medium">Peak 30d</th>
                  <th className="px-4 py-2 text-right font-medium">Risk</th>
                </tr>
              </thead>
              <tbody>
                {shownAssets.slice(0, 20).map((a, idx) => (
                  <tr key={`cap-asset-${a.key}-${idx}`} className="border-b hover:bg-muted/40">
                    <td className="px-4 py-2 font-medium">{a.name}</td>
                    <td className="px-4 py-2 text-muted-foreground">{a.service}</td>
                    <td className="px-4 py-2 text-muted-foreground">{a.region}</td>
                    <td className="px-4 py-2">
                      <UtilBar value={a.utilization} />
                    </td>
                    <td className="px-4 py-2 text-right font-semibold">{Math.round(a.headroom)}%</td>
                    <td className="px-4 py-2 text-right font-semibold text-red-600">
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span className="cursor-help underline decoration-dotted decoration-red-400">
                            {Math.round(a.peak30d)}%
                          </span>
                        </TooltipTrigger>
                        <TooltipContent side="left" className="max-w-xs text-xs space-y-2 text-left bg-slate-900 border-slate-700">
                          <p className="font-semibold text-white">Peak 30-day projection</p>
                          <p className="text-slate-300">Highest projected utilization in the next 30 days, based on current load + event demand in this region.</p>
                          <div className="font-mono text-[10px] rounded bg-white/10 px-2 py-1.5 space-y-0.5 text-slate-200">
                            <div>Current utilization : {a.utilization}%{a.utilization === 0 ? " ⚠" : ""}</div>
                            <div>+ Event load        : +{Math.max(0, Math.round(a.peak30d - a.utilization))}%</div>
                            <div className="border-t border-white/20 mt-0.5 pt-0.5 font-bold text-white">= Peak 30d          : {Math.round(a.peak30d)}%</div>
                          </div>
                          {(a.events ?? []).length > 0 && (
                            <div className="text-[10px] text-slate-300">
                              <p className="font-semibold text-slate-200 mb-0.5">Upcoming events in {a.region}:</p>
                              {(a.events ?? []).slice(0, 3).map((e: string, i: number) => (
                                <p key={i} className="truncate">· {e}</p>
                              ))}
                              {(a.events ?? []).length > 3 && <p className="text-slate-400">+{(a.events ?? []).length - 3} more</p>}
                            </div>
                          )}
                          {a.utilization === 0 && (
                            <p className="text-amber-300 text-[10px]">⚠ Utilization is 0% — no CloudWatch data yet. Run a scrape to load real CPU baseline.</p>
                          )}
                        </TooltipContent>
                      </Tooltip>
                    </td>
                    <td className="px-4 py-2 text-right">
                      <Badge variant={RISK[a.risk]?.cls}>{RISK[a.risk]?.label}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2">
            <Scale className="h-4 w-4 text-primary" /> Scale plans
          </CardTitle>
          <CardDescription>
            {data.plans.length} at-risk assets · projected {fmtCurrency(costDelta)} additional spend to absorb peak demand
            <span className="mt-0.5 block text-xs font-normal">
              Peak util = current utilization + modelled load from upcoming planned events in the same region (capped at 100%).
            </span>
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                  <th className="px-4 py-2 font-medium">Plan</th>
                  <th className="px-4 py-2 font-medium">Action</th>
                  <th className="px-4 py-2 text-right font-medium">Current util</th>
                  <th className="px-4 py-2 text-right font-medium">Peak util</th>
                  <th className="px-4 py-2 text-right font-medium">Cost 30d</th>
                  <th className="px-4 py-2 text-right font-medium">Projected</th>
                  <th className="px-4 py-2 text-right font-medium">Impact</th>
                </tr>
              </thead>
              <tbody>
                {data.plans.map((p, idx) => (
                  <tr key={`cap-plan-${p.assetKey}-${p.action}-${idx}`} onClick={() => setPlan(p)} className="cursor-pointer border-b hover:bg-muted/40">
                    <td className="px-4 py-2">
                      <p className="font-medium">{p.name}</p>
                      <p className="text-xs text-muted-foreground">{p.service} · {p.region}</p>
                    </td>
                    <td className="px-4 py-2">
                      <Badge variant={p.risk === "critical" ? "destructive" : "default"} className="gap-1">
                        {p.action === "scale-out" ? <ArrowUpRight className="h-3 w-3" /> : <Zap className="h-3 w-3" />}
                        {ACTION_LABEL[p.action] || p.action}
                      </Badge>
                    </td>
                    <td className="px-4 py-2 text-right">
                      {Math.round(p.currentUtilization)}%
                      {!p.hasTelemetry ? <span className="ml-1 text-[10px] text-muted-foreground">no data</span> : null}
                    </td>
                    <td className="px-4 py-2 text-right font-semibold text-red-600">{Math.round(p.peakUtilization)}%</td>
                    <td className="px-4 py-2 text-right text-muted-foreground">{fmtCurrency(p.currentCost)}</td>
                    <td className="px-4 py-2 text-right font-semibold">{fmtCurrency(p.projectedCost)}</td>
                    <td className="px-4 py-2 text-right font-semibold text-emerald-600">+{fmtCurrency(p.estImpact)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {data.plans.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">No at-risk assets — fleet has sufficient headroom.</p> : null}
          </div>
        </CardContent>
      </Card>

      <Dialog open={!!plan} onOpenChange={(open) => !open && setPlan(null)}>
        <DialogContent className="max-w-xl">
          {plan ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <Scale className="h-5 w-5 text-primary" /> {ACTION_LABEL[plan.action]} — {plan.name}
                  <Badge variant={plan.risk === "critical" ? "destructive" : "default"}>{RISK[plan.risk].label}</Badge>
                </DialogTitle>
              </DialogHeader>
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  <div className="rounded-md border p-3">
                    <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Current util</p>
                    <p className="mt-0.5 text-lg font-bold">
                      {Math.round(plan.currentUtilization)}%
                      {!plan.hasTelemetry ? <span className="ml-1 text-[10px] font-normal text-muted-foreground">no data</span> : null}
                    </p>
                  </div>
                  <div className="rounded-md border p-3">
                    <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Peak util</p>
                    <p className="mt-0.5 text-lg font-bold text-red-600">{Math.round(plan.peakUtilization)}%</p>
                  </div>
                  <div className="rounded-md border p-3">
                    <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Headroom after peak</p>
                    <p className="mt-0.5 text-lg font-bold">{Math.round(plan.headroom)}%</p>
                  </div>
                  <div className="rounded-md border p-3">
                    <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Event load</p>
                    <p className="mt-0.5 text-lg font-bold">+{Math.round(plan.eventLoad)} pts</p>
                  </div>
                  <div className="rounded-md border p-3">
                    <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Cost 30d</p>
                    <p className="mt-0.5 text-lg font-bold">{fmtCurrency(plan.currentCost)}</p>
                  </div>
                  <div className="rounded-md border p-3">
                    <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Projected</p>
                    <p className="mt-0.5 text-lg font-bold">{fmtCurrency(plan.projectedCost)}</p>
                  </div>
                </div>
                {plan.drivingEvents.length > 0 ? (
                  <div className="rounded-md border p-4 text-sm">
                    <p className="font-medium">Driven by planned events</p>
                    <ul className="mt-1 list-inside list-disc text-muted-foreground">
                      {plan.drivingEvents.slice(0, 4).map((e, i) => (
                        <li key={`drv-${plan.assetKey}-${i}`}>{e}</li>
                      ))}
                    </ul>
                    {plan.drivingEvents.length > 4 ? (
                      <p className="mt-1 text-xs text-muted-foreground">+{plan.drivingEvents.length - 4} more</p>
                    ) : null}
                  </div>
                ) : null}
                {!plan.hasTelemetry ? (
                  <p className="text-xs text-muted-foreground">
                    No utilization or cost telemetry has been ingested for this asset yet, so current util shows 0% and the
                    cost impact cannot be estimated. Sync provider metrics and cost data to refine this plan.
                  </p>
                ) : null}
                <div className="rounded-md border p-4 text-sm">
                  <p className="font-medium">{ACTION_EXPLAIN[plan.action]}</p>
                  <p className="mt-1 text-muted-foreground">{plan.detail}</p>
                </div>
                <div className="flex items-center justify-between rounded-md border px-4 py-3">
                  <span className="text-sm font-medium">Estimated cost impact</span>
                  <span className="text-base font-bold text-emerald-600">+{fmtCurrency(plan.estImpact)} / mo</span>
                </div>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function UtilBar({ value }: { value: number }) {
  const color = value >= 85 ? "#dc2626" : value >= 70 ? "#d97706" : "#2563eb";
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full" style={{ width: Math.min(100, value) + "%", background: color }} />
      </div>
      <span className="text-xs font-medium tabular-nums">{Math.round(value)}%</span>
    </div>
  );
}
