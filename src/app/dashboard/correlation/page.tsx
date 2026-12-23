"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Activity, Crosshair, DollarSign, Gauge, Radar, Scale, TrendingUp, TriangleAlert, Zap } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MetricCard } from "@/components/metric-card";
import { AwsServiceIcon } from "@/components/aws-service-icon";
import { BarsChart, LoadingChart } from "@/components/charts";
import { fmtCurrency, fmtDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

interface EventCorrelation {
  id: string;
  customer: string;
  type: string;
  region: string;
  startedAt: string;
  endedAt: string | null;
  status: string;
  services: string[];
  source: "detected" | "seeded";
  predicted: number;
  baselineCost: number;
  actualCost: number;
  incrementalCost: number;
  deltaPct: number;
  trafficBaseline: number;
  trafficPeak: number;
  trafficDeltaPct: number;
  errorRateDeltaPct: number;
  confidence: number;
}

interface HistoryPoint {
  date: string;
  cost: number;
  events: number;
}

interface CorrelationData {
  summary: {
    events: number;
    measured: number;
    detected: number;
    seeded: number;
    totalIncremental: number;
    totalActual: number;
    totalPredicted: number;
    ratio: number;
    avgConfidence: number;
    avgTrafficDeltaPct: number;
  };
  events: EventCorrelation[];
  history: HistoryPoint[];
}

const TYPE_LABEL: Record<string, string> = {
  deploy: "Deploy",
  "traffic-spike": "Traffic spike",
  "cost-anomaly": "Cost anomaly",
  capacity: "Capacity",
  incident: "Incident",
};

const STATUS: Record<string, { label: string; cls: "default" | "secondary" | "destructive" }> = {
  active: { label: "Active", cls: "default" },
  completed: { label: "Completed", cls: "secondary" },
  failed: { label: "Failed", cls: "destructive" },
};

function fmtTraffic(n: number) {
  if (n >= 1000000) return (n / 1000000).toFixed(1) + "M";
  if (n >= 1000) return Math.round(n / 1000) + "k";
  return String(n);
}

export default function CorrelationPage() {
  const [data, setData] = useState<CorrelationData | null>(null);
  const [selected, setSelected] = useState<EventCorrelation | null>(null);
  const [metric, setMetric] = useState("cost");
  const [scanning, setScanning] = useState(false);

  const load = useCallback(async () => {
    const json = await fetch("/api/events/correlation")
      .then((r) => r.json())
      .catch(() => null);
    if (json) setData(json);
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/events/correlation")
      .then((r) => r.json())
      .then((json) => !cancelled && setData(json))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  async function runScan() {
    setScanning(true);
    try {
      const json = await fetch("/api/events/anomalies", { method: "POST" }).then((r) => r.json());
      if (json?.events) setData({ summary: json.summary, events: json.events, history: data?.history || [] });
      await load();
    } finally {
      setScanning(false);
    }
  }

  const byType = useMemo(() => {
    if (!data) return [];
    const m = new Map<string, number>();
    for (const e of data.events) m.set(e.type, (m.get(e.type) || 0) + e.incrementalCost);
    return Array.from(m.entries())
      .map(([type, cost]) => ({ type, cost: Math.round(cost) }))
      .sort((a, b) => b.cost - a.cost);
  }, [data]);

  if (!data) {
    return (
      <div className="space-y-6">
        <h1 className="text-xl font-bold tracking-tight">Event Cost Correlation</h1>
        <Card>
          <CardContent>
            <LoadingChart height={300} label="Measuring event deltas against the cost ledger…" />
          </CardContent>
        </Card>
      </div>
    );
  }

  const s = data.summary;

  return (
    <div className="space-y-6">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold tracking-tight">Event Cost Correlation</h1>
            <p className="text-sm text-muted-foreground">
              Real correlation: events are discovered by the anomaly detector scanning the{" "}
              <span className="font-mono">resource_cost</span> and{" "}
              <span className="font-mono">newrelic_metrics</span> ledgers, then each event&apos;s incremental cost is measured
              (actual − seasonal baseline) and persisted for history.
            </p>
          </div>
          <button
            onClick={runScan}
            disabled={scanning}
            className="cursor-pointer inline-flex items-center gap-2 rounded-md border border-primary/40 bg-primary/10 px-3 py-2 text-sm font-medium text-primary transition-colors hover:bg-primary/20 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Radar className="h-4 w-4" />
            {scanning ? "Scanning ledgers…" : "Run anomaly scan"}
          </button>
        </div>
      </div>

      <div className="grid gap-4 grid-cols-2 xl:grid-cols-4">
        <MetricCard
          title="Detected events"
          value={String(s.measured)}
          sub={s.detected > 0 ? `${s.detected} anomaly-detector · ${s.seeded} seeded fallback` : "seeded events (no anomalies yet)"}
          icon={Radar}
          iconClass="bg-blue-500/10 text-blue-600"
        />
        <MetricCard title="Incremental cost" value={fmtCurrency(s.totalIncremental)} sub="actual vs baseline" icon={DollarSign} iconClass="bg-red-500/10 text-red-600" />
        <MetricCard title="Predicted vs actual" value={s.ratio.toFixed(2) + "×"} sub={fmtCurrency(s.totalPredicted) + " predicted"} icon={Scale} iconClass="bg-amber-500/10 text-amber-600" />
        <MetricCard title="Avg confidence" value={s.avgConfidence + "%"} sub={`${s.avgTrafficDeltaPct}% avg traffic lift`} icon={Gauge} iconClass="bg-emerald-500/10 text-emerald-600" />
      </div>

      {data.history && data.history.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle>Measured event cost history</CardTitle>
            <CardDescription>Persisted from event_cost_summary — daily incremental cost across correlated events</CardDescription>
          </CardHeader>
          <CardContent>
            <BarsChart data={data.history} xKey="date" yKey="cost" name="Cost" height={200} format={fmtCurrency} />
          </CardContent>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle>Incremental cost by event type</CardTitle>
            <CardDescription>Measured, not seeded</CardDescription>
          </CardHeader>
          <CardContent>
            <BarsChart data={byType} xKey="type" yKey="cost" name="Cost" height={220} format={fmtCurrency} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-col gap-3 space-y-0 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle>Event detail</CardTitle>
              <CardDescription>Click a row to inspect its measured breakdown</CardDescription>
            </div>
            <div className="flex items-center gap-1.5">
              {[
                { key: "cost", label: "Cost" },
                { key: "traffic", label: "Traffic" },
              ].map((m) => (
                <button
                  key={m.key}
                  onClick={() => setMetric(m.key)}
                  className={cn(
                    "cursor-pointer rounded-md border px-3 py-1.5 text-xs font-medium capitalize transition-colors",
                    metric === m.key ? "border-primary/40 bg-primary/10 text-primary" : "text-muted-foreground"
                  )}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                    <th className="px-4 py-2 font-medium">Event</th>
                    <th className="px-4 py-2 font-medium">Source</th>
                    <th className="px-4 py-2 text-right font-medium">{metric === "cost" ? "Incremental" : "Traffic Δ"}</th>
                    <th className="px-4 py-2 text-right font-medium">{metric === "cost" ? "Baseline" : "Baseline"}</th>
                    <th className="px-4 py-2 text-right font-medium">Confidence</th>
                  </tr>
                </thead>
                <tbody>
                  {data.events.slice(0, 12).map((e) => (
                    <tr key={e.id} onClick={() => setSelected(e)} className="cursor-pointer border-b hover:bg-muted/40">
                      <td className="px-4 py-2">
                        <p className="font-medium">{e.customer}</p>
                        <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                          <span>{TYPE_LABEL[e.type] || e.type} · {e.region} · {fmtDateTime(e.startedAt)}</span>
                          {e.services.slice(0, 4).map((s) => (
                            <AwsServiceIcon key={s} service={s} size={13} />
                          ))}
                          {e.services.length > 4 ? <span className="text-[10px]">+{e.services.length - 4}</span> : null}
                        </p>
                      </td>
                      <td className="px-4 py-2">
                        <Badge variant={e.source === "detected" ? "default" : "secondary"} className="text-[10px]">
                          {e.source === "detected" ? "Detected" : "Seeded"}
                        </Badge>
                      </td>
                      <td className="px-4 py-2 text-right font-semibold">
                        {metric === "cost" ? fmtCurrency(e.incrementalCost) : (e.trafficDeltaPct >= 0 ? "+" : "") + e.trafficDeltaPct + "%"}
                      </td>
                      <td className="px-4 py-2 text-right text-muted-foreground">
                        {metric === "cost" ? fmtCurrency(e.baselineCost) : fmtTraffic(e.trafficBaseline)}
                      </td>
                      <td className="px-4 py-2 text-right">
                        <Confidence value={e.confidence} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      </div>

      <Dialog open={!!selected} onOpenChange={(open) => !open && setSelected(null)}>
        <DialogContent className="max-w-xl">
          {selected ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  {selected.type === "incident" ? (
                    <Crosshair className="h-5 w-5 text-primary" />
                  ) : selected.type === "cost-anomaly" ? (
                    <TriangleAlert className="h-5 w-5 text-primary" />
                  ) : selected.type === "traffic-spike" ? (
                    <TrendingUp className="h-5 w-5 text-primary" />
                  ) : (
                    <Activity className="h-5 w-5 text-primary" />
                  )}
                  {TYPE_LABEL[selected.type] || selected.type} — {selected.customer}
                  <Badge variant={STATUS[selected.status]?.cls}>{STATUS[selected.status]?.label}</Badge>
                </DialogTitle>
              </DialogHeader>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <div className="rounded-md border p-3">
                  <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Predicted</p>
                  <p className="mt-0.5 text-lg font-bold">{fmtCurrency(selected.predicted)}</p>
                </div>
                <div className="rounded-md border p-3">
                  <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Baseline cost</p>
                  <p className="mt-0.5 text-lg font-bold">{fmtCurrency(selected.baselineCost)}</p>
                </div>
                <div className="rounded-md border p-3">
                  <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Actual cost</p>
                  <p className="mt-0.5 text-lg font-bold">{fmtCurrency(selected.actualCost)}</p>
                </div>
                <div className="rounded-md border p-3">
                  <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Incremental</p>
                  <p className="mt-0.5 text-lg font-bold text-red-600">{fmtCurrency(selected.incrementalCost)}</p>
                </div>
                <div className="rounded-md border p-3">
                  <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Traffic baseline</p>
                  <p className="mt-0.5 text-lg font-bold">{fmtTraffic(selected.trafficBaseline)} /min</p>
                </div>
                <div className="rounded-md border p-3">
                  <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Traffic peak</p>
                  <p className="mt-0.5 text-lg font-bold">{fmtTraffic(selected.trafficPeak)} /min</p>
                </div>
              </div>

              <div className="rounded-md border p-4">
                <p className="mb-2 text-sm font-medium">Measured deltas</p>
                <div className="space-y-2 text-sm">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Cost delta vs baseline</span>
                    <span className="font-semibold text-red-600">+{selected.deltaPct}%</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Traffic lift vs baseline</span>
                    <span className="font-semibold text-blue-600">+{selected.trafficDeltaPct}%</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Error rate change</span>
                    <span className={cn("font-semibold", selected.errorRateDeltaPct > 20 ? "text-red-600" : "text-emerald-600")}>
                      {selected.errorRateDeltaPct > 0 ? "+" : ""}
                      {selected.errorRateDeltaPct}%
                    </span>
                  </div>
                </div>
              </div>

              <div className="rounded-md border p-4">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">Correlation confidence</span>
                  <span className="text-base font-bold text-emerald-600">{selected.confidence}%</span>
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div className="h-full rounded-full bg-emerald-500" style={{ width: selected.confidence + "%" }} />
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <Zap className="h-3.5 w-3.5" /> Services measured:
                  </span>
                  {selected.services.length ? (
                    selected.services.map((s) => (
                      <Badge key={s} variant="outline" className="gap-1 font-normal">
                        <AwsServiceIcon service={s} size={13} />
                        {s}
                      </Badge>
                    ))
                  ) : (
                    <span>region-wide</span>
                  )}
                </div>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Confidence({ value }: { value: number }) {
  const color = value >= 70 ? "text-emerald-600" : value >= 45 ? "text-amber-600" : "text-red-600";
  return <span className={"font-semibold " + color}>{value}%</span>;
}
