"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  CalendarClock,
  DollarSign,
  Flame,
  Gauge,
  Receipt,
  RefreshCw,
  ShieldAlert,
  Tags,
  Target,
  TrendingUp,
  TriangleAlert,
  Wallet,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MetricCard } from "@/components/metric-card";
import { AwsServiceIcon, AwsServiceLabel, resolveAwsService } from "@/components/aws-service-icon";
import { BarsChart, DonutChart, LineChartCard, LoadingChart } from "@/components/charts";
import { CostExplorer, CostExplorerHeader } from "@/components/cost-explorer";
import { CostDrilldown } from "@/components/cost-drilldown";
import { fmtCurrency, fmtCurrencyCompact, fmtDateTime, fmtDurationMin } from "@/lib/format";
import { cn } from "@/lib/utils";

interface Dim {
  key: string;
  cost: number;
  events: number;
  costPerMin: number;
}
interface Metrics {
  totalIncremental: number;
  totalActual: number;
  events: number;
  avgPerEvent: number;
  costPerMin: number;
  activeEvents: number;
  activeCost: number;
  topService: string | null;
  topRegion: string | null;
}
interface HistoryPoint {
  date: string;
  cost: number;
  events: number;
  costPerMin: number;
}
interface MeterEvent {
  eventId: string;
  customer: string;
  region: string;
  type: string;
  severity: string;
  startedAt: string;
  durationMin: number;
  costSoFar: number;
  ratePerMin: number;
  ratePerHour: number;
  projectedNextHour: number;
}
interface Meter {
  activeCount: number;
  totalRatePerMin: number;
  totalRatePerHour: number;
  projectedNextHour: number;
  events: MeterEvent[];
}
interface ChargebackLine {
  eventId: string;
  customer: string;
  type: string;
  startedAt: string;
  eventCost: number;
  rate: number;
  amount: number;
}
interface Chargeback {
  enabled: boolean;
  rate: number;
  byEvent: ChargebackLine[];
  totals: { events: number; eventCost: number; amount: number };
}
interface ForecastWindow {
  id: string;
  windowStart: string;
  windowEnd: string;
  region: string;
  asset: string;
  eventType: string;
  dayOfWeek: string;
  hour: number;
  predictedCost: number;
  confidence: number;
  recurrence: number;
}
interface Forecast {
  windows: ForecastWindow[];
  summary: { total: number; highConfidence: number; expectedCost: number };
}
interface BudgetAlert {
  budgetId: string;
  budgetName: string;
  eventId: string;
  eventType: string;
  customer: string;
  impactCost: number;
  spendBeforePct: number;
  spendAfterPct: number;
  breached: boolean;
  atRisk: boolean;
}
interface Efficiency {
  eventId: string;
  customer: string;
  type: string;
  region: string;
  cost: number;
  calls: number;
  costPerCall: number;
  costPerMillion: number;
  peakCpm: number;
  rating: "good" | "fair" | "poor";
}
interface Risk {
  eventId: string;
  customer: string;
  type: string;
  region: string;
  severity: string;
  score: number;
  level: "low" | "medium" | "high";
  confidence: number;
  cost: number;
  errorDeltaPct: number;
  trafficDeltaPct: number;
}
interface CostSlo {
  id: string;
  name: string;
  description: string;
  sli: string;
  scope: string;
  target: number;
  measured: number;
  status: "healthy" | "warning" | "critical";
  costImpact: number;
  costEvents: number;
  costStatus: "none" | "monitor" | "warning" | "critical";
}
interface Allocation {
  key: string;
  value: string;
  amount: number;
  events: number;
}
interface Tag {
  eventId: string;
  key: string;
  value: string;
}
interface RecentEvent {
  eventId: string;
  customer: string;
  type: string;
  region: string;
  severity: string;
  status: string;
  startedAt: string;
  durationMin: number;
  incrementalCost: number;
  costPerMin: number;
  confidence: number;
  services: number;
}
interface Debrief {
  eventId: string;
  type: string;
  customer: string;
  region: string;
  asset: string;
  services: string[];
  severity: string;
  summary: string;
  startedAt: string;
  endedAt: string | null;
  durationMin: number;
  predicted: number;
  baselineCost: number;
  actualCost: number;
  incrementalCost: number;
  deltaPct: number;
  confidence: number;
  riskScore: number;
  riskLevel: string;
  costPerMin: number;
  topService: string | null;
  tags: Tag[];
  recommendation: string;
}

interface Overview {
  generatedAt?: string;
  metrics?: Metrics;
  breakdown?: { byService: Dim[]; byCustomer: Dim[]; byRegion: Dim[]; byAsset: Dim[] };
  history?: HistoryPoint[];
  meter?: Meter;
  chargeback?: Chargeback;
  forecast?: Forecast;
  budgetAlerts?: BudgetAlert[];
  efficiencies?: Efficiency[];
  riskScores?: Risk[];
  slos?: CostSlo[];
  allocations?: { allocations: Allocation[]; total: number };
  tags?: Tag[];
  ledger?: RecentEvent[];
}

const TYPE_LABEL: Record<string, string> = {
  deploy: "Deploy",
  "traffic-spike": "Traffic spike",
  "cost-anomaly": "Cost anomaly",
  capacity: "Capacity",
  incident: "Incident",
};

const SEVERITY_CLS: Record<string, "default" | "secondary" | "destructive"> = {
  low: "secondary",
  medium: "default",
  high: "destructive",
};

const EFFICIENCY_CLS: Record<string, { label: string; cls: "default" | "secondary" | "destructive" }> = {
  good: { label: "Good", cls: "secondary" },
  fair: { label: "Fair", cls: "default" },
  poor: { label: "Poor", cls: "destructive" },
};

const RISK_CLS: Record<string, { label: string; cls: "default" | "secondary" | "destructive" }> = {
  low: { label: "Low", cls: "secondary" },
  medium: { label: "Medium", cls: "default" },
  high: { label: "High", cls: "destructive" },
};

export default function EventCostPage() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [debrief, setDebrief] = useState<Debrief | null>(null);
  const [debriefLoading, setDebriefLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/events/cost-insights", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to load event cost insights");
      setOverview(json);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!selected) return;
    setDebriefLoading(true);
    fetch(`/api/events/cost-insights/debrief?eventId=${encodeURIComponent(selected)}`)
      .then((r) => r.json())
      .then((d) => setDebrief(d))
      .catch(() => setDebrief(null))
      .finally(() => setDebriefLoading(false));
  }, [selected]);

  const m = overview?.metrics;
  const meter = overview?.meter;
  const breakdown = overview?.breakdown;
  const chargeback = overview?.chargeback;
  const forecast = overview?.forecast;

  const topServiceDonut = useMemo(
    () => (breakdown?.byService || []).map((d) => ({ name: d.key, value: d.cost })),
    [breakdown]
  );

  const historyData = useMemo(
    () => (overview?.history || []).map((h) => ({ date: h.date, cost: h.cost, events: h.events })),
    [overview]
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Event Cost Intelligence</h1>
          <p className="text-sm text-muted-foreground">
            Everything an event costs: normalized ledger, live meter, forecast, risk, chargeback, budget impact, efficiency, cost-aware
            SLOs and tag allocations.
          </p>
        </div>
        <button
          onClick={load}
          disabled={loading}
          className="cursor-pointer inline-flex items-center gap-2 rounded-md border bg-background px-3 py-1.5 text-sm font-medium transition-colors hover:bg-muted disabled:opacity-60"
        >
          <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} />
          Refresh
        </button>
      </div>

      {error ? (
        <Card>
          <CardContent className="py-6 text-sm text-destructive">{error}</CardContent>
        </Card>
      ) : null}

      {!overview && loading ? (
        <Card>
          <CardContent>
            <LoadingChart height={280} label="Building event cost intelligence…" />
          </CardContent>
        </Card>
      ) : overview ? (
        <>
          <MetricGrid m={m} meter={meter} />

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">
                <CostExplorerHeader />
              </CardTitle>
              <CardDescription>
                Per-hour platform cost across the ledger — drag to zoom, brush to pan, hover any bucket for its exact cost.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <CostExplorer onSelectEvent={setSelected} />
            </CardContent>
          </Card>

          <CostDrilldown />

          {meter && meter.activeCount > 0 ? <LiveMeterCard meter={meter} /> : null}

          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2">
                  <TrendingUp className="h-4 w-4 text-primary" /> Event cost history
                </CardTitle>
                <CardDescription>Daily incremental event cost (30d)</CardDescription>
              </CardHeader>
              <CardContent>
                {historyData.length ? (
                  <LineChartCard
                    data={historyData}
                    xKey="date"
                    lines={[
                      { key: "cost", name: "Event cost", color: "#7c3aed" },
                      { key: "events", name: "Events", color: "#0891b2" },
                    ]}
                    format={fmtCurrencyCompact}
                    height={220}
                  />
                ) : (
                  <LoadingChart height={220} label="No history yet — run an anomaly scan first" />
                )}
              </CardContent>
            </Card>

            <ForecastCard forecast={forecast} />
          </div>

          <BreakdownGrid
            byService={breakdown?.byService || []}
            byRegion={breakdown?.byRegion || []}
            topServiceDonut={topServiceDonut}
          />

          <div className="grid gap-6 lg:grid-cols-2">
            <RiskCard risks={overview?.riskScores || []} />
            <BudgetAlertsCard alerts={overview?.budgetAlerts || []} />
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <ChargebackCard chargeback={chargeback} />
            <EfficiencyCard items={overview?.efficiencies || []} />
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <SloCard slos={overview?.slos || []} />
            <AllocationsCard allocations={overview?.allocations} />
          </div>

          <TagManager tags={overview?.tags || []} events={overview?.ledger || []} onChanged={load} />

          <LedgerTable events={overview?.ledger || []} onSelect={setSelected} />
        </>
      ) : null}

      <Dialog open={!!selected} onOpenChange={(open) => !open && setSelected(null)}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          {debriefLoading ? (
            <DialogHeader>
              <DialogTitle>Loading debrief…</DialogTitle>
            </DialogHeader>
          ) : debrief ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <span className="flex h-7 w-7 items-center justify-center rounded-md bg-primary/10 text-primary">
                    <Activity className="h-4 w-4" />
                  </span>
                  {TYPE_LABEL[debrief.type] || debrief.type} — {debrief.customer}
                  <Badge variant={SEVERITY_CLS[debrief.severity]}>{debrief.severity}</Badge>
                </DialogTitle>
                <DialogDescription>
                  {debrief.eventId} · {debrief.region} · risk {debrief.riskScore}/100 ({debrief.riskLevel})
                </DialogDescription>
              </DialogHeader>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <DebriefStat label="Incremental" value={fmtCurrency(debrief.incrementalCost)} />
                <DebriefStat label="Baseline" value={fmtCurrency(debrief.baselineCost)} />
                <DebriefStat label="Actual" value={fmtCurrency(debrief.actualCost)} />
                <DebriefStat label="Cost / min" value={fmtCurrency(debrief.costPerMin)} />
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <DebriefStat label="Started" value={fmtDateTime(debrief.startedAt)} />
                <DebriefStat label="Duration" value={fmtDurationMin(debrief.durationMin)} />
                <DebriefStat label="Confidence" value={debrief.confidence + "%"} />
                <DebriefStat label="Delta" value={(debrief.deltaPct >= 0 ? "+" : "") + debrief.deltaPct + "%"} />
              </div>

              <div className="rounded-md border p-4">
                <p className="text-sm text-muted-foreground">{debrief.summary}</p>
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm font-medium">
                  <span className="inline-flex items-center gap-1.5">
                    Top service:
                    <AwsServiceIcon service={debrief.topService || debrief.asset} size={17} />
                    <span className="text-foreground">{debrief.topService || debrief.asset || "—"}</span>
                  </span>
                  {debrief.services.length ? (
                    <span className="flex flex-wrap items-center gap-1">
                      {debrief.services.map((s) => (
                        <Badge key={s} variant="secondary" className="gap-1 font-normal">
                          <AwsServiceIcon service={s} size={13} />
                          {s}
                        </Badge>
                      ))}
                    </span>
                  ) : null}
                </div>
              </div>

              {debrief.tags.length ? (
                <div className="flex flex-wrap gap-1.5">
                  {debrief.tags.map((t) => (
                    <Badge key={t.key} variant="outline">
                      {t.key}: {t.value}
                    </Badge>
                  ))}
                </div>
              ) : null}

              <div className="rounded-md bg-primary/5 p-4">
                <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-primary">Recommendation</p>
                <p className="text-sm">{debrief.recommendation}</p>
              </div>
            </>
          ) : (
            <DialogHeader>
              <DialogTitle>Event not found</DialogTitle>
            </DialogHeader>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

function MetricGrid({ m, meter }: { m?: Metrics; meter?: Meter }) {
  return (
    <div className="grid gap-4 grid-cols-2 xl:grid-cols-6">
      <MetricCard
        title="Total event cost"
        value={fmtCurrencyCompact(m?.totalIncremental || 0)}
        delta={null}
        sub="incremental"
        icon={DollarSign}
        iconClass="bg-violet-500/10 text-violet-600"
      />
      <MetricCard title="Events" value={String(m?.events || 0)} delta={null} sub="measured" icon={Activity} iconClass="bg-blue-500/10 text-blue-600" />
      <MetricCard
        title="Avg / event"
        value={fmtCurrency(m?.avgPerEvent || 0)}
        delta={null}
        sub="normalized"
        icon={Gauge}
        iconClass="bg-emerald-500/10 text-emerald-600"
      />
      <MetricCard
        title="Cost / minute"
        value={m ? fmtCurrency(m.costPerMin) + "/min" : "—"}
        delta={null}
        sub="across events"
        icon={Flame}
        iconClass="bg-amber-500/10 text-amber-600"
      />
      <MetricCard
        title="Active events"
        value={String(meter ? meter.activeCount : m?.activeEvents || 0)}
        delta={null}
        sub={meter ? fmtCurrency(meter.totalRatePerMin) + "/min now" : "live meter"}
        icon={CalendarClock}
        iconClass="bg-red-500/10 text-red-600"
      />
      <MetricCard
        title="Active cost"
        value={fmtCurrencyCompact(meter ? meter.totalRatePerHour : m?.activeCost || 0)}
        delta={null}
        sub="/hr projected"
        icon={TrendingUp}
        iconClass="bg-cyan-500/10 text-cyan-600"
      />
    </div>
  );
}

function LiveMeterCard({ meter }: { meter: Meter }) {
  return (
    <Card className="border-amber-500/30">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2">
          <Flame className="h-4 w-4 text-amber-500" /> Live event cost meter
        </CardTitle>
        <CardDescription>
          In-flight events billing right now — {fmtCurrency(meter.totalRatePerMin)}/min, {fmtCurrency(meter.totalRatePerHour)}/hr, projected{" "}
          {fmtCurrency(meter.projectedNextHour)} in the next hour.
        </CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-2 font-medium">Event</th>
                <th className="px-4 py-2 font-medium">Region</th>
                <th className="px-4 py-2 text-right font-medium">$/min</th>
                <th className="px-4 py-2 text-right font-medium">$/hr</th>
                <th className="px-4 py-2 text-right font-medium">Cost so far</th>
                <th className="px-4 py-2 text-right font-medium">Next hour</th>
              </tr>
            </thead>
            <tbody>
              {meter.events.map((e) => (
                <tr key={e.eventId} className="border-b hover:bg-muted/40">
                  <td className="px-4 py-2 font-medium">{e.customer}</td>
                  <td className="px-4 py-2 text-muted-foreground">{e.region}</td>
                  <td className="px-4 py-2 text-right font-semibold text-amber-600">{fmtCurrency(e.ratePerMin)}</td>
                  <td className="px-4 py-2 text-right">{fmtCurrency(e.ratePerHour)}</td>
                  <td className="px-4 py-2 text-right">{fmtCurrency(e.costSoFar)}</td>
                  <td className="px-4 py-2 text-right">{fmtCurrency(e.projectedNextHour)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

function ForecastCard({ forecast }: { forecast?: Forecast }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2">
          <CalendarClock className="h-4 w-4 text-primary" /> Event cost forecast
        </CardTitle>
        <CardDescription>
          {forecast ? `${forecast.summary.total} windows · ${forecast.summary.highConfidence} high-confidence · ${fmtCurrencyCompact(forecast.summary.expectedCost)} expected` : "Next 14 days"}
        </CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        {!forecast?.windows.length ? (
          <div className="p-6 text-center text-sm text-muted-foreground">No forecast windows yet — run an anomaly scan.</div>
        ) : (
          <div className="max-h-[340px] divide-y overflow-y-auto">
            {forecast.windows.map((w) => (
              <div key={w.id} className="flex items-center gap-3 px-4 py-2.5">
                <div className="flex-1">
                  <p className="text-sm font-medium">
                    {w.dayOfWeek} {String(w.hour).padStart(2, "0")}:00 UTC — {TYPE_LABEL[w.eventType] || w.eventType}
                  </p>
                  <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                    <span>{w.region}</span>
                    <span>·</span>
                    <AwsServiceLabel service={w.asset} iconSize={14} />
                    <span>·</span>
                    <span>{w.recurrence}× in history</span>
                  </p>
                </div>
                <div className="w-24">
                  <div className="mb-0.5 flex justify-between text-[10px] text-muted-foreground">
                    <span>confidence</span>
                    <span>{w.confidence}%</span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-muted">
                    <div
                      className="h-1.5 rounded-full bg-primary"
                      style={{ width: `${Math.min(100, w.confidence)}%` }}
                    />
                  </div>
                </div>
                <div className="w-24 text-right">
                  <p className="text-sm font-semibold">{fmtCurrencyCompact(w.predictedCost)}</p>
                  <p className="text-[10px] text-muted-foreground">predicted</p>
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function BreakdownGrid({
  byService,
  byRegion,
  topServiceDonut,
}: {
  byService: Dim[];
  byRegion: Dim[];
  topServiceDonut: Array<{ name: string; value: number }>;
}) {
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle>Breakdown by service</CardTitle>
          <CardDescription>Where event-driven spend concentrates</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
            <div className="shrink-0 sm:w-44">
              <DonutChart
                data={topServiceDonut}
                colors={topServiceDonut.map((d, i) => resolveAwsService(d.name)?.color || ["#2563eb", "#7c3aed", "#059669", "#d97706", "#dc2626", "#0891b2"][i % 6])}
                height={180}
                showLegend={false}
              />
            </div>
            <div className="flex-1 space-y-1.5 pt-1">
              {byService.slice(0, 6).map((d) => (
                <div key={d.key} className="flex items-center gap-2 text-xs">
                  <AwsServiceIcon service={d.key} size={17} />
                  <span className="flex-1 truncate text-muted-foreground">{d.key}</span>
                  <span className="text-muted-foreground">{d.events} evt</span>
                  <span className="w-14 text-right font-medium">{fmtCurrencyCompact(d.cost)}</span>
                </div>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2">
          <CardTitle>Breakdown by region</CardTitle>
          <CardDescription>Cost per event, normalized to $/min</CardDescription>
        </CardHeader>
        <CardContent>
          <BarsChart
            data={byRegion.map((d) => ({ region: d.key, cost: d.cost }))}
            xKey="region"
            yKey="cost"
            name="Event cost"
            format={fmtCurrencyCompact}
            height={220}
          />
        </CardContent>
      </Card>
    </div>
  );
}

function RiskCard({ risks }: { risks: Risk[] }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 text-primary" /> Event cost risk
        </CardTitle>
        <CardDescription>0–100 score blending severity, cost share, confidence, error and traffic delta</CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        <div className="max-h-[360px] overflow-y-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-2 font-medium">Event</th>
                <th className="px-4 py-2 font-medium">Type</th>
                <th className="px-4 py-2 text-right font-medium">Cost</th>
                <th className="px-4 py-2 text-right font-medium">Score</th>
              </tr>
            </thead>
            <tbody>
              {risks.map((r) => (
                <tr key={r.eventId} className="border-b hover:bg-muted/40">
                  <td className="px-4 py-2 font-medium">{r.customer}</td>
                  <td className="px-4 py-2">
                    <Badge variant="outline">{TYPE_LABEL[r.type] || r.type}</Badge>
                  </td>
                  <td className="px-4 py-2 text-right">{fmtCurrencyCompact(r.cost)}</td>
                  <td className="px-4 py-2 text-right">
                    <div className="inline-flex items-center gap-2">
                      <div className="h-1.5 w-16 rounded-full bg-muted">
                        <div
                          className={cn("h-1.5 rounded-full", r.score >= 70 ? "bg-destructive" : r.score >= 45 ? "bg-amber-500" : "bg-emerald-500")}
                          style={{ width: `${r.score}%` }}
                        />
                      </div>
                      <Badge variant={RISK_CLS[r.level]?.cls}>{r.score}</Badge>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {risks.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">No events to score.</p> : null}
        </div>
      </CardContent>
    </Card>
  );
}

function BudgetAlertsCard({ alerts }: { alerts: BudgetAlert[] }) {
  const visible = alerts.filter((a) => a.breached || a.atRisk).slice(0, 8);
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2">
          <TriangleAlert className="h-4 w-4 text-primary" /> Event-triggered budget impact
        </CardTitle>
        <CardDescription>How each event moves the budget toward / past its limit</CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        <div className="max-h-[360px] overflow-y-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-2 font-medium">Budget</th>
                <th className="px-4 py-2 font-medium">Event</th>
                <th className="px-4 py-2 text-right font-medium">Impact</th>
                <th className="px-4 py-2 text-right font-medium">Util</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((a) => (
                <tr key={a.budgetId + a.eventId} className="border-b hover:bg-muted/40">
                  <td className="px-4 py-2 font-medium">{a.budgetName}</td>
                  <td className="px-4 py-2 text-muted-foreground">{a.eventType} · {a.customer || "—"}</td>
                  <td className="px-4 py-2 text-right font-semibold">{fmtCurrency(a.impactCost)}</td>
                  <td className="px-4 py-2 text-right">
                    <Badge variant={a.breached ? "destructive" : a.atRisk ? "default" : "secondary"}>
                      {a.spendBeforePct.toFixed(1)} → {a.spendAfterPct.toFixed(1)}%
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {visible.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">No budget thresholds pushed yet.</p> : null}
        </div>
      </CardContent>
    </Card>
  );
}

function ChargebackCard({ chargeback }: { chargeback?: Chargeback }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2">
          <Receipt className="h-4 w-4 text-primary" /> Per-event chargeback
        </CardTitle>
        <CardDescription>
          {chargeback
            ? `${chargeback.enabled ? "Enabled" : "Disabled"} · rate ${Math.round(chargeback.rate * 100)}% · ${fmtCurrencyCompact(chargeback.totals.amount)} billable`
            : "Rate-configured pass-through"}
        </CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        <div className="max-h-[340px] overflow-y-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-2 font-medium">Customer</th>
                <th className="px-4 py-2 font-medium">Event</th>
                <th className="px-4 py-2 text-right font-medium">Event cost</th>
                <th className="px-4 py-2 text-right font-medium">Billable</th>
              </tr>
            </thead>
            <tbody>
              {(chargeback?.byEvent || []).slice(0, 8).map((l) => (
                <tr key={l.eventId} className="border-b hover:bg-muted/40">
                  <td className="px-4 py-2 font-medium">{l.customer}</td>
                  <td className="px-4 py-2 text-muted-foreground">{TYPE_LABEL[l.type] || l.type}</td>
                  <td className="px-4 py-2 text-right">{fmtCurrency(l.eventCost)}</td>
                  <td className="px-4 py-2 text-right font-semibold">{fmtCurrency(l.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!chargeback?.byEvent.length ? <p className="py-8 text-center text-sm text-muted-foreground">No chargeable events yet.</p> : null}
        </div>
      </CardContent>
    </Card>
  );
}

function EfficiencyCard({ items }: { items: Efficiency[] }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2">
          <Wallet className="h-4 w-4 text-primary" /> Cost efficiency
        </CardTitle>
        <CardDescription>Event $ cost per call — lower is better</CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        <div className="max-h-[340px] overflow-y-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-2 font-medium">Event</th>
                <th className="px-4 py-2 text-right font-medium">Calls</th>
                <th className="px-4 py-2 text-right font-medium">$/M calls</th>
                <th className="px-4 py-2 text-right font-medium">Rating</th>
              </tr>
            </thead>
            <tbody>
              {items.slice(0, 8).map((e) => (
                <tr key={e.eventId} className="border-b hover:bg-muted/40">
                  <td className="px-4 py-2 font-medium">{e.customer}</td>
                  <td className="px-4 py-2 text-right text-muted-foreground">{e.calls.toLocaleString()}</td>
                  <td className="px-4 py-2 text-right font-semibold">{fmtCurrency(e.costPerMillion)}</td>
                  <td className="px-4 py-2 text-right">
                    <Badge variant={EFFICIENCY_CLS[e.rating]?.cls}>{EFFICIENCY_CLS[e.rating]?.label}</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {items.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">No traffic events to rate.</p> : null}
        </div>
      </CardContent>
    </Card>
  );
}

function SloCard({ slos }: { slos: CostSlo[] }) {
  const affected = slos.filter((s) => s.costStatus !== "none");
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2">
          <Target className="h-4 w-4 text-primary" /> Cost-aware SLOs
        </CardTitle>
        <CardDescription>Events attach $ impact to SLO scopes — cost amplifies the burn</CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        <div className="max-h-[340px] overflow-y-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-2 font-medium">SLO</th>
                <th className="px-4 py-2 text-right font-medium">Cost impact</th>
                <th className="px-4 py-2 text-right font-medium">Events</th>
                <th className="px-4 py-2 text-right font-medium">Cost status</th>
              </tr>
            </thead>
            <tbody>
              {affected.map((s) => (
                <tr key={s.id} className="border-b hover:bg-muted/40">
                  <td className="px-4 py-2 font-medium">{s.name}</td>
                  <td className="px-4 py-2 text-right font-semibold">{fmtCurrency(s.costImpact)}</td>
                  <td className="px-4 py-2 text-right text-muted-foreground">{s.costEvents}</td>
                  <td className="px-4 py-2 text-right">
                    <Badge variant={s.costStatus === "critical" ? "destructive" : s.costStatus === "warning" ? "default" : s.costStatus === "monitor" ? "secondary" : "outline"}>
                      {s.costStatus}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {affected.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">No SLOs impacted by events yet.</p> : null}
        </div>
      </CardContent>
    </Card>
  );
}

function AllocationsCard({ allocations }: { allocations?: { allocations: Allocation[]; total: number } }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2">
          <Tags className="h-4 w-4 text-primary" /> Tag-based cost allocations
        </CardTitle>
        <CardDescription>
          {allocations && allocations.allocations.length ? `${fmtCurrencyCompact(allocations.total)} allocated across ${allocations.allocations.length} tag values` : "Tag events to allocate cost"}
        </CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        <div className="max-h-[340px] overflow-y-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-2 font-medium">Tag</th>
                <th className="px-4 py-2 font-medium">Value</th>
                <th className="px-4 py-2 text-right font-medium">Events</th>
                <th className="px-4 py-2 text-right font-medium">Amount</th>
              </tr>
            </thead>
            <tbody>
              {(allocations?.allocations || []).map((a) => (
                <tr key={a.key + a.value} className="border-b hover:bg-muted/40">
                  <td className="px-4 py-2 font-medium">{a.key}</td>
                  <td className="px-4 py-2 text-muted-foreground">{a.value}</td>
                  <td className="px-4 py-2 text-right text-muted-foreground">{a.events}</td>
                  <td className="px-4 py-2 text-right font-semibold">{fmtCurrency(a.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!allocations?.allocations.length ? <p className="py-8 text-center text-sm text-muted-foreground">Tag an event below to build allocations.</p> : null}
        </div>
      </CardContent>
    </Card>
  );
}

function TagManager({ tags, events, onChanged }: { tags: Tag[]; events: RecentEvent[]; onChanged: () => void }) {
  const [eventId, setEventId] = useState("");
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!eventId || !key || !value) return;
    setBusy(true);
    try {
      const res = await fetch("/api/events/cost-insights/tags", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventId, tags: { [key]: value } }),
      });
      if (res.ok) {
        setKey("");
        setValue("");
        onChanged();
      }
    } finally {
      setBusy(false);
    }
  }

  async function remove(t: Tag) {
    await fetch(
      `/api/events/cost-insights/tags?eventId=${encodeURIComponent(t.eventId)}&key=${encodeURIComponent(t.key)}`,
      { method: "DELETE" }
    );
    onChanged();
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2">
          <Tags className="h-4 w-4 text-primary" /> Event cost tags
        </CardTitle>
        <CardDescription>Tag events (owner, project, environment…) — each tag allocates the event cost</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1">
            <label className="text-[11px] uppercase tracking-wide text-muted-foreground">Event</label>
            <select
              value={eventId}
              onChange={(e) => setEventId(e.target.value)}
              className="h-9 rounded-md border bg-background px-2 text-sm"
            >
              <option value="">Select…</option>
              {events.map((ev) => (
                <option key={ev.eventId} value={ev.eventId}>
                  {ev.customer} — {TYPE_LABEL[ev.type] || ev.type}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-[11px] uppercase tracking-wide text-muted-foreground">Key</label>
            <input
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder="owner"
              className="h-9 w-32 rounded-md border bg-background px-2 text-sm"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-[11px] uppercase tracking-wide text-muted-foreground">Value</label>
            <input
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder="fin-ops"
              className="h-9 w-32 rounded-md border bg-background px-2 text-sm"
            />
          </div>
          <button
            type="submit"
            disabled={busy || !eventId || !key || !value}
            className="cursor-pointer inline-flex h-9 items-center gap-2 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground transition-opacity disabled:opacity-50"
          >
            Tag event
          </button>
        </form>

        {tags.length ? (
          <div className="flex flex-wrap gap-1.5">
            {tags.map((t) => (
              <Badge key={t.eventId + t.key} variant="outline" className="gap-1 pr-1">
                {t.key}: {t.value}
                <button
                  onClick={() => remove(t)}
                  title="Remove tag"
                  className="cursor-pointer rounded px-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  ×
                </button>
              </Badge>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">No tags yet.</p>
        )}
      </CardContent>
    </Card>
  );
}

function LedgerTable({ events, onSelect }: { events: RecentEvent[]; onSelect: (id: string) => void }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2">
          <DollarSign className="h-4 w-4 text-primary" /> Event cost ledger
        </CardTitle>
        <CardDescription>Every detected event with its incremental cost, normalized to $/min — click for the debrief</CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-2 font-medium">Event</th>
                <th className="px-4 py-2 font-medium">Type</th>
                <th className="px-4 py-2 font-medium">Region</th>
                <th className="px-4 py-2 text-right font-medium">Services</th>
                <th className="px-4 py-2 text-right font-medium">Duration</th>
                <th className="px-4 py-2 text-right font-medium">Cost</th>
                <th className="px-4 py-2 text-right font-medium">$/min</th>
                <th className="px-4 py-2 text-right font-medium">Confidence</th>
              </tr>
            </thead>
            <tbody>
              {events.map((ev) => (
                <tr key={ev.eventId} onClick={() => onSelect(ev.eventId)} className="cursor-pointer border-b hover:bg-muted/40">
                  <td className="px-4 py-2 font-medium">{ev.customer}</td>
                  <td className="px-4 py-2">
                    <Badge variant="outline">{TYPE_LABEL[ev.type] || ev.type}</Badge>
                  </td>
                  <td className="px-4 py-2 text-muted-foreground">{ev.region}</td>
                  <td className="px-4 py-2 text-right text-muted-foreground">{ev.services}</td>
                  <td className="px-4 py-2 text-right text-muted-foreground">{fmtDurationMin(ev.durationMin)}</td>
                  <td className="px-4 py-2 text-right font-semibold">{fmtCurrency(ev.incrementalCost)}</td>
                  <td className="px-4 py-2 text-right text-muted-foreground">{fmtCurrency(ev.costPerMin)}</td>
                  <td className="px-4 py-2 text-right text-muted-foreground">{ev.confidence}%</td>
                </tr>
              ))}
            </tbody>
          </table>
          {events.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">No detected events yet — run an anomaly scan on the Events page.</p> : null}
        </div>
      </CardContent>
    </Card>
  );
}

function DebriefStat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-md border p-3">
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</p>
      <div className="mt-0.5 truncate text-sm font-semibold">{value}</div>
    </div>
  );
}
