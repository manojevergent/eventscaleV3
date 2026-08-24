"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Boxes,
  Bookmark,
  Calculator,
  Database,
  Gauge,
  Layers,
  Plus,
  RefreshCcw,
  Save,
  Scale,
  Server,
  Share2,
  Trash2,
  TrendingUp,
  Zap,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { MetricCard } from "@/components/metric-card";
import { LoadingChart } from "@/components/charts";
import { fmtCurrency, fmtCompact } from "@/lib/format";
import { cn } from "@/lib/utils";
import { computeApiGroupStats, makeApiGroup, makeApiGroupRow, type ApiGroup } from "@/lib/capacity-planner";

interface FleetNode {
  tier: string;
  instanceType: string;
  count: number;
  cpuUtilPct?: number;
}

interface TierPlan {
  tier: string;
  label: string;
  engine: string;
  instanceType: string;
  vcpu: number;
  memoryGb: number;
  pricePerHour: number;
  loadUnit: "rps" | "qps";
  load: number;
  perVcpuCapacity: number;
  perInstanceCapacity: number;
  currentCount: number;
  requiredInstances: number;
  currentUtilPct: number;
  projectedUtilPct: number;
  delta: number;
  action: "scale-out" | "scale-in" | "keep" | "add" | "resize";
  reason: string;
  suggestion?: { instanceType: string; vcpu: number; memoryGb: number; count: number } | null;
  currentCostPerHr: number;
  requiredCostPerHr: number;
}

interface PlannerResult {
  input: {
    eventName: string;
    engine: string;
    concurrency: number;
    requestsPerConcurrentPerSec: number;
    queriesPerRequest: number;
    readRatio: number;
    headroomPct: number;
    fleet: FleetNode[];
  };
  derived: { rps: number; qps: number; readQps: number; writeQps: number; headroomCeilingPct: number };
  tiers: TierPlan[];
  summary: {
    currentCostPerHr: number;
    requiredCostPerHr: number;
    deltaCostPerHr: number;
    deltaInstances: number;
    bottleneck: string | null;
    risk: "healthy" | "warning" | "critical";
  };
  insights: string[];
}

interface Preset {
  id: string;
  name: string;
  description: string;
  concurrency: number;
  requestsPerConcurrentPerSec: number;
  readRatio: number;
}

interface InventoryData {
  source: string;
  region: string;
  generatedAt: string;
  engine: string;
  fleet: FleetNode[];
  instances: Array<{ instanceId: string; instanceType: string; name: string; tier: string; cpuUtilPct: number | null }>;
}

interface PlannerTemplate {
  id: string;
  name: string;
  customer: string;
  region: string;
  engine: string;
  config: string;
  createdAt?: string;
  updatedAt?: string;
}

interface ApiData {
  generatedAt: string;
  presets: Preset[];
  defaultFactors: Record<string, number>;
  inventory: InventoryData;
  engineOptions: string[];
  plan: PlannerResult;
}

interface PredictedWindow {
  id: string;
  region: string;
  asset: string;
  eventType: string;
  dayOfWeek: string;
  hour: number;
  startsAt: string;
  endsAt: string;
  confidence: number;
  expectedIncremental: number;
  expectedTrafficPeak: number;
  recurrenceCount: number;
  recommendation: string;
  source: "detected" | "seeded";
}

interface ForecastData {
  generatedAt: string;
  horizonDays: number;
  windows: PredictedWindow[];
  summary: { total: number; highConfidence: number; expectedCost: number };
}

const ACTION_STYLE: Record<string, { label: string; cls: string }> = {
  keep: { label: "Keep", cls: "bg-muted text-muted-foreground" },
  "scale-out": { label: "Scale out", cls: "bg-amber-500/10 text-amber-600" },
  add: { label: "Add", cls: "bg-red-500/10 text-red-600" },
  "scale-in": { label: "Scale in", cls: "bg-emerald-500/10 text-emerald-600" },
  resize: { label: "Resize", cls: "bg-blue-500/10 text-blue-600" },
};

const RISK: Record<string, { label: string; cls: "default" | "secondary" | "destructive" }> = {
  healthy: { label: "Healthy", cls: "secondary" },
  warning: { label: "Watch", cls: "default" },
  critical: { label: "Critical", cls: "destructive" },
};

const ENGINE_TIERS: Record<string, string[]> = {
  tidb: ["app", "tiproxy", "tidb", "tikv"],
  aurora: ["app", "sql-writer", "sql-reader"],
  rds: ["app", "sql-writer", "sql-reader"],
};

const HEADROOMS = [15, 20, 25, 30];

export default function CapacityPlannerPage() {
  const [data, setData] = useState<ApiData | null>(null);
  const [forecast, setForecast] = useState<ForecastData | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncNote, setSyncNote] = useState("");

  const [engine, setEngine] = useState("tidb");
  const [eventName, setEventName] = useState("Sports Final");
  const [concurrency, setConcurrency] = useState("2000000");
  const [rpsPerUser, setRpsPerUser] = useState("0.05");
  const [queriesPerRequest, setQueriesPerRequest] = useState("8");
  const [readRatio, setReadRatio] = useState("0.85");
  const [headroomPct, setHeadroomPct] = useState(25);
  const [fleet, setFleet] = useState<FleetNode[]>([]);
  const [result, setResult] = useState<PlannerResult | null>(null);
  const [region, setRegion] = useState("us-east-1");
  const [templates, setTemplates] = useState<PlannerTemplate[]>([]);
  const [tplName, setTplName] = useState("");
  const [tplCustomer, setTplCustomer] = useState("");
  const [tplNote, setTplNote] = useState("");

  // API workload groups (e.g. 3 APIs × 10 queries + 8 APIs × 12 queries)
  const [apiGroups, setApiGroups] = useState<ApiGroup[]>(() => [
    makeApiGroup("Event API mix", [
      { count: 3, queries: 10 },
      { count: 8, queries: 12 },
      { count: 10, queries: 6 },
    ]),
  ]);
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [newGroupName, setNewGroupName] = useState("");

  useEffect(() => {
    fetch("/api/capacity-planner?engine=tidb&region=us-east-1")
      .then((r) => r.json())
      .then((json: ApiData) => {
        setData(json);
        setEngine(json.plan.input.engine);
        setFleet(json.inventory.fleet.length ? json.inventory.fleet : json.plan.input.fleet);
        setResult(json.plan);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
    fetch("/api/capacity-planner/forecast?days=7")
      .then((r) => r.json())
      .then(setForecast)
      .catch(() => {});
    fetch("/api/capacity-planner/templates")
      .then((r) => r.json())
      .then((json: { templates: PlannerTemplate[] }) => setTemplates(json.templates || []))
      .catch(() => {});
  }, []);

  const currentFleet = useMemo(() => fleet.filter((f) => ENGINE_TIERS[engine]?.includes(f.tier)), [fleet, engine]);

  const activeGroup = apiGroups.find((g) => g.id === activeGroupId) ?? null;
  const activeStats = activeGroup ? computeApiGroupStats(activeGroup) : null;
  const effectiveQpr = activeStats ? activeStats.weightedQueriesPerRequest : Number(queriesPerRequest) || 0;

  function applyPreset(p: Preset) {
    setEventName(p.name);
    setConcurrency(String(p.concurrency));
    setRpsPerUser(String(p.requestsPerConcurrentPerSec));
    setReadRatio(String(p.readRatio));
  }

  async function runPlan() {
    setRunning(true);
    try {
      const res = await fetch("/api/capacity-planner", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventName,
          engine,
          concurrency: Number(concurrency),
          requestsPerConcurrentPerSec: Number(rpsPerUser),
          queriesPerRequest: effectiveQpr,
          readRatio: Number(readRatio),
          headroomPct,
          fleet,
          region,
        }),
      });
      const json = await res.json();
      setResult(json.result);
    } catch {
    } finally {
      setRunning(false);
    }
  }

  async function syncFromAws() {
    setSyncing(true);
    setSyncNote("");
    try {
      const res = await fetch("/api/capacity-planner/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ engine, region }),
      });
      const json = await res.json();
      if (json.inventory) {
        setFleet(json.inventory.fleet.length ? json.inventory.fleet : fleet);
        setSyncNote(
          `Synced ${json.inventory.instances.length} instances (${json.inventory.source}, ${json.inventory.region}). Click Run plan to refresh.`,
        );
      } else {
        setSyncNote(json.error || "Sync failed");
      }
    } catch (e) {
      setSyncNote(String(e));
    } finally {
      setSyncing(false);
    }
  }

  function loadTemplate(t: PlannerTemplate) {
    let cfg: Partial<PlannerTemplate> & Record<string, unknown> = {};
    try {
      cfg = JSON.parse(t.config || "{}");
    } catch {}
    setEventName(String(cfg.eventName || t.name));
    setEngine(cfg.engine || t.engine || "tidb");
    setRegion(t.region || cfg.region || "us-east-1");
    setConcurrency(String(cfg.concurrency ?? 2000000));
    setRpsPerUser(String(cfg.requestsPerConcurrentPerSec ?? 0.05));
    setQueriesPerRequest(String(cfg.queriesPerRequest ?? 8));
    setReadRatio(String(cfg.readRatio ?? 0.85));
    setHeadroomPct(Number(cfg.headroomPct ?? 25));
    if (Array.isArray(cfg.apiGroups) && cfg.apiGroups.length) setApiGroups(cfg.apiGroups as ApiGroup[]);
    setActiveGroupId(typeof cfg.activeGroupId === "string" ? cfg.activeGroupId : null);
    setEditingGroupId(null);
    if (Array.isArray(cfg.fleet) && cfg.fleet.length) setFleet(cfg.fleet as FleetNode[]);
    setTplCustomer(t.customer || "");
    setTplNote(`Loaded template "${t.name}"${t.customer ? ` for ${t.customer}` : ""}${t.region ? ` (${t.region})` : ""}. Click Run plan to recompute.`);
  }

  async function saveTemplate() {
    const name = tplName.trim();
    if (!name) {
      setTplNote("Enter a template name first.");
      return;
    }
    const config = JSON.stringify({
      eventName,
      engine,
      region,
      concurrency: Number(concurrency),
      requestsPerConcurrentPerSec: Number(rpsPerUser),
      queriesPerRequest: effectiveQpr,
      readRatio: Number(readRatio),
      headroomPct,
      awsMultiAz: true,
      fleet,
      apiGroups,
      activeGroupId,
    });
    try {
      const res = await fetch("/api/capacity-planner/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, customer: tplCustomer, region, engine, config }),
      });
      const json = await res.json();
      if (json.template) {
        setTemplates((prev) => [json.template, ...prev.filter((t) => t.id !== json.template.id)]);
        setTplName("");
        setTplNote(`Saved template "${json.template.name}" (${json.template.customer || "no customer"} / ${json.template.region}).`);
      } else {
        setTplNote(json.error || "Save failed");
      }
    } catch (e) {
      setTplNote(String(e));
    }
  }

  async function deleteTemplate(id: string, name: string) {
    try {
      await fetch(`/api/capacity-planner/templates?id=${id}`, { method: "DELETE" });
      setTemplates((prev) => prev.filter((t) => t.id !== id));
      setTplNote(`Deleted template "${name}".`);
    } catch (e) {
      setTplNote(String(e));
    }
  }

  function updateFleetNode(idx: number, patch: Partial<FleetNode>) {
    setFleet((prev) => prev.map((n, i) => (i === idx ? { ...n, ...patch } : n)));
  }

  function addApiGroup() {
    const name = newGroupName.trim() || "API group " + (apiGroups.length + 1);
    const g = makeApiGroup(name);
    setApiGroups((prev) => [...prev, g]);
    setEditingGroupId(g.id);
    setNewGroupName("");
  }

  function updateApiGroup(groupId: string, patch: Partial<ApiGroup>) {
    setApiGroups((prev) => prev.map((g) => (g.id === groupId ? { ...g, ...patch } : g)));
  }

  function updateGroupRow(groupId: string, rowId: string, patch: { count?: number; queries?: number }) {
    setApiGroups((prev) =>
      prev.map((g) => (g.id === groupId ? { ...g, rows: g.rows.map((r) => (r.id === rowId ? { ...r, ...patch } : r)) } : g)),
    );
  }

  function removeGroupRow(groupId: string, rowId: string) {
    setApiGroups((prev) => prev.map((g) => (g.id === groupId ? { ...g, rows: g.rows.filter((r) => r.id !== rowId) } : g)));
  }

  function deleteApiGroup(groupId: string) {
    setApiGroups((prev) => prev.filter((g) => g.id !== groupId));
    if (activeGroupId === groupId) setActiveGroupId(null);
    if (editingGroupId === groupId) setEditingGroupId(null);
  }

  if (loading) {
    return (
      <div className="space-y-6">
        <h1 className="text-xl font-bold tracking-tight">Event Capacity Planner</h1>
        <Card>
          <CardContent>
            <LoadingChart height={300} label="Loading fleet inventory…" />
          </CardContent>
        </Card>
      </div>
    );
  }

  const summary = result?.summary;
  const derived = result?.derived;
  const rps = Number(concurrency) * Number(rpsPerUser);
  const qps = rps * effectiveQpr;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Event Capacity Planner</h1>
          <p className="text-sm text-muted-foreground">
            Size the data stack for event concurrency with 20–25% headroom. Every 1 API request fans out to{" "}
            {effectiveQpr || "N"}
            {activeStats ? (
              <>
                {" "}SQL queries <span className="text-primary">(weighted from "{activeGroup?.name}")</span>
              </>
            ) : (
              " SQL queries"
            )}
            .
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={region}
            onChange={(e) => setRegion(e.target.value)}
            className="h-9 rounded-md border border-border bg-background px-2 text-sm"
            style={{ cursor: "pointer" }}
            aria-label="Region"
          >
            {["us-east-1", "us-west-2", "eu-west-1", "ap-south-1", "ap-northeast-1"].map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
          <Button variant="outline" size="sm" onClick={syncFromAws} disabled={syncing}>
            <RefreshCcw className={cn("mr-1.5 h-3.5 w-3.5", syncing && "animate-spin")} />
            {syncing ? "Fetching…" : "Fetch from AWS"}
          </Button>
          <Button size="sm" onClick={runPlan} disabled={running}>
            <Calculator className="mr-1.5 h-3.5 w-3.5" />
            {running ? "Planning…" : "Run plan"}
          </Button>
        </div>
      </div>

      {syncNote ? (
        <Card className="border-primary/30 bg-primary/5">
          <CardContent className="p-3 text-sm">{syncNote}</CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader className="flex flex-col gap-3 space-y-0 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <TrendingUp className="h-4 w-4 text-primary" /> Predicted anomaly windows — next {forecast?.horizonDays ?? 7} days
            </CardTitle>
            <CardDescription>
              When the next anomaly is likely to hit (from detection history seasonality), with confidence + a pre-scaling recommendation
            </CardDescription>
          </div>
          {forecast ? (
            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              <span>
                <b className="text-foreground">{forecast.summary.total}</b> window{forecast.summary.total === 1 ? "" : "s"}
              </span>
              <span>
                <b className="text-amber-600">{forecast.summary.highConfidence}</b> high-confidence
              </span>
              <span>
                ~<b className="text-foreground">{fmtCurrency(forecast.summary.expectedCost)}</b> expected impact
              </span>
            </div>
          ) : null}
        </CardHeader>
        <CardContent className="p-0">
          {!forecast ? (
            <div className="p-4">
              <LoadingChart height={120} />
            </div>
          ) : forecast.windows.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">No anomaly history yet — run an anomaly scan from the correlation page.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                    <th className="px-4 py-2 font-medium">Window</th>
                    <th className="px-4 py-2 font-medium">Type</th>
                    <th className="px-4 py-2 font-medium">Region</th>
                    <th className="px-4 py-2 text-right font-medium">Confidence</th>
                    <th className="px-4 py-2 text-right font-medium">Expected impact</th>
                    <th className="px-4 py-2 text-right font-medium">Peak cpm</th>
                    <th className="px-4 py-2 font-medium">Pre-scaling</th>
                  </tr>
                </thead>
                <tbody>
                  {forecast.windows.map((w) => (
                    <tr key={w.id} className="border-b border-border/60 last:border-0">
                      <td className="px-4 py-2.5">
                        <span className="font-medium">
                          {w.dayOfWeek} {String(w.hour).padStart(2, "0")}:00 UTC
                        </span>
                        <span className="block text-[11px] text-muted-foreground">
                          {w.recurrenceCount}× in 90d · {new Date(w.startsAt).toLocaleDateString()}
                          {w.source === "seeded" ? " · seeded" : ""}
                        </span>
                      </td>
                      <td className="px-4 py-2.5">
                        <Badge variant="outline" className="text-[10px]">
                          {w.eventType}
                        </Badge>
                      </td>
                      <td className="px-4 py-2.5 text-muted-foreground">{w.region}</td>
                      <td className="px-4 py-2.5 text-right">
                        <span className={cn("font-semibold", w.confidence >= 70 ? "text-red-600" : w.confidence >= 50 ? "text-amber-600" : "text-muted-foreground")}>
                          {w.confidence}%
                        </span>
                        <div className="h-1.5 w-full max-w-[90px] ml-auto rounded bg-muted">
                          <div
                            className={cn("h-1.5 rounded", w.confidence >= 70 ? "bg-red-500" : w.confidence >= 50 ? "bg-amber-500" : "bg-muted-foreground/40")}
                            style={{ width: `${w.confidence}%` }}
                          />
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-right font-semibold">{fmtCurrency(w.expectedIncremental)}</td>
                      <td className="px-4 py-2.5 text-right text-muted-foreground">{w.expectedTrafficPeak ? w.expectedTrafficPeak.toLocaleString() : "—"}</td>
                      <td className="px-4 py-2.5 text-xs text-muted-foreground">{w.recommendation}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Config */}
        <div className="space-y-6">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2">
                <Zap className="h-4 w-4 text-primary" /> Event load
              </CardTitle>
              <CardDescription>Pick a preset or enter a custom traffic profile</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex flex-wrap gap-2">
                {(data?.presets || []).map((p) => (
                  <Button key={p.id} variant="outline" size="sm" onClick={() => applyPreset(p)} title={p.description}>
                    {p.name}
                  </Button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="eventName">Event name</Label>
                  <Input id="eventName" value={eventName} onChange={(e) => setEventName(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="concurrency">Peak concurrency</Label>
                  <Input id="concurrency" type="number" value={concurrency} onChange={(e) => setConcurrency(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="rpsPerUser">Requests / user / sec</Label>
                  <Input id="rpsPerUser" type="number" step="0.01" value={rpsPerUser} onChange={(e) => setRpsPerUser(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="qpr">Queries / request {activeStats ? <span className="text-primary">(from API group)</span> : null}</Label>
                  <Input
                    id="qpr"
                    type="number"
                    value={activeStats ? activeStats.weightedQueriesPerRequest : queriesPerRequest}
                    onChange={(e) => setQueriesPerRequest(e.target.value)}
                    disabled={!!activeStats}
                    className={activeStats ? "bg-muted" : undefined}
                  />
                  {activeStats ? (
                    <p className="text-[11px] text-muted-foreground">Driven by the active API group — clear it below to set manually.</p>
                  ) : null}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="readRatio">Read ratio</Label>
                  <Input id="readRatio" type="number" step="0.05" min="0" max="1" value={readRatio} onChange={(e) => setReadRatio(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label>Headroom</Label>
                  <div className="flex gap-1.5">
                    {HEADROOMS.map((h) => (
                      <button
                        key={h}
                        onClick={() => setHeadroomPct(h)}
                        className={cn(
                          "cursor-pointer h-9 flex-1 rounded-md border text-xs font-medium transition-colors",
                          headroomPct === h ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-muted",
                        )}
                      >
                        {h}%
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Estimated load: <b>{fmtCompact(rps)} RPS</b> → <b>{fmtCompact(qps)} DB QPS</b> ({fmtCompact(qps * Number(readRatio))} read /{" "}
                {fmtCompact(qps * (1 - Number(readRatio)))} write)
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2">
                <Share2 className="h-4 w-4 text-primary" /> API workload groups
              </CardTitle>
              <CardDescription>
                Model the API surface as query sets — e.g. 3 APIs of 10 queries, 8 APIs of 12 queries, 10 APIs of 6 queries in one group.
                Traffic is spread evenly across APIs, so the group drives a weighted queries/request.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex gap-2">
                <Input
                  placeholder="New group name (e.g. Checkout APIs)"
                  value={newGroupName}
                  onChange={(e) => setNewGroupName(e.target.value)}
                  className="h-8 text-xs"
                  onKeyDown={(e) => e.key === "Enter" && addApiGroup()}
                />
                <Button size="sm" variant="outline" className="h-8 shrink-0" onClick={addApiGroup}>
                  <Plus className="mr-1 h-3.5 w-3.5" /> New group
                </Button>
              </div>

              {apiGroups.length === 0 ? (
                <p className="text-xs text-muted-foreground">No API groups yet — create one to drive the fan-out automatically.</p>
              ) : (
                <div className="space-y-3">
                  {apiGroups.map((g) => {
                    const stats = computeApiGroupStats(g);
                    const isActive = activeGroupId === g.id;
                    const isEditing = editingGroupId === g.id;
                    return (
                      <div key={g.id} className={cn("rounded-lg border", isActive ? "border-primary/50 bg-primary/5" : "border-border")}>
                        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                          <div className="flex min-w-0 items-center gap-2">
                            {isEditing ? (
                              <Input
                                value={g.name}
                                onChange={(e) => updateApiGroup(g.id, { name: e.target.value })}
                                className="h-7 w-44 text-xs"
                              />
                            ) : (
                              <button
                                onClick={() => setEditingGroupId(isEditing ? null : g.id)}
                                className="cursor-pointer truncate text-sm font-medium hover:text-primary"
                                title="Click to rename / edit rows"
                              >
                                {g.name}
                              </button>
                            )}
                            {stats ? (
                              <span className="shrink-0 text-[11px] text-muted-foreground">
                                {stats.totalApis} APIs · weighted {stats.weightedQueriesPerRequest} q/req
                              </span>
                            ) : null}
                            {isActive ? <Badge className="bg-primary/10 text-primary">in plan</Badge> : null}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setEditingGroupId(isEditing ? null : g.id)}>
                              {isEditing ? "Done" : "Edit"}
                            </Button>
                            {isActive ? (
                              <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => setActiveGroupId(null)}>
                                Clear
                              </Button>
                            ) : (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 px-2 text-xs"
                                onClick={() => setActiveGroupId(g.id)}
                                disabled={!stats}
                              >
                                Use in plan
                              </Button>
                            )}
                            <button
                              onClick={() => deleteApiGroup(g.id)}
                              className="cursor-pointer text-muted-foreground hover:text-destructive"
                              aria-label={`Delete ${g.name}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        {isEditing ? (
                          <div className="space-y-2 border-t px-3 py-2.5">
                            {g.rows.map((r) => {
                              const rowStat = stats?.rows.find((s) => s.id === r.id);
                              return (
                                <div key={r.id} className="flex flex-wrap items-center gap-2 text-xs">
                                  <Input
                                    type="number"
                                    min={1}
                                    value={r.count}
                                    onChange={(e) => updateGroupRow(g.id, r.id, { count: Math.max(0, Number(e.target.value)) })}
                                    className="h-7 w-16"
                                    aria-label="API count"
                                  />
                                  <span className="text-muted-foreground">APIs ×</span>
                                  <Input
                                    type="number"
                                    min={1}
                                    value={r.queries}
                                    onChange={(e) => updateGroupRow(g.id, r.id, { queries: Math.max(0, Number(e.target.value)) })}
                                    className="h-7 w-16"
                                    aria-label="Queries per API request"
                                  />
                                  <span className="text-muted-foreground">queries</span>
                                  {rowStat ? (
                                    <span className="text-[11px] text-muted-foreground">
                                      → {rowStat.queriesFanout} queries/cycle · {rowStat.sharePct}% of API traffic
                                    </span>
                                  ) : null}
                                  <button
                                    onClick={() => removeGroupRow(g.id, r.id)}
                                    className="ml-auto cursor-pointer text-muted-foreground hover:text-destructive"
                                    aria-label="Remove row"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </button>
                                </div>
                              );
                            })}
                            <div className="flex items-center justify-between gap-2">
                              <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => updateApiGroup(g.id, { rows: [...g.rows, makeApiGroupRow()] })}>
                                <Plus className="mr-1 h-3 w-3" /> Add row
                              </Button>
                              {stats ? (
                                <p className="text-[11px] text-muted-foreground">
                                  {stats.totalApis} APIs · {stats.totalQueriesFanout} queries per full cycle · effective{" "}
                                  <b className="text-foreground">{stats.weightedQueriesPerRequest}</b> queries/request
                                </p>
                              ) : (
                                <p className="text-[11px] text-muted-foreground">Add at least one row with APIs &gt; 0 and queries &gt; 0.</p>
                              )}
                            </div>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2">
                <Database className="h-4 w-4 text-primary" /> Database engine
              </CardTitle>
              <CardDescription>TiDB scales across TiProxy + TiDB + TiKV; Aurora / RDS split writer vs readers</CardDescription>
            </CardHeader>
            <CardContent>
              <Tabs value={engine} onValueChange={setEngine}>
                <TabsList className="w-full">
                  <TabsTrigger value="tidb" className="flex-1">
                    TiDB
                  </TabsTrigger>
                  <TabsTrigger value="aurora" className="flex-1">
                    Aurora
                  </TabsTrigger>
                  <TabsTrigger value="rds" className="flex-1">
                    RDS
                  </TabsTrigger>
                </TabsList>
              </Tabs>
              <div className="mt-4 space-y-2">
                {ENGINE_TIERS[engine]?.map((tier) => {
                  const spec = data?.plan.tiers.find((t) => t.tier === tier);
                  return (
                    <div key={tier} className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                      <span className="font-medium">{spec?.label ?? tier}</span>
                      <span className="text-xs text-muted-foreground">
                        {spec ? `${spec.vcpu} vCPU / ${spec.memoryGb} GB` : ""}
                      </span>
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2">
                <Bookmark className="h-4 w-4 text-primary" /> Saved templates
              </CardTitle>
              <CardDescription>Save this config under a name so you can recall what was used before — per customer and region</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="tplName">Template name</Label>
                <Input
                  id="tplName"
                  placeholder="e.g. Sports Final — ap-south-1"
                  value={tplName}
                  onChange={(e) => setTplName(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="tplCustomer">Customer (optional)</Label>
                <Input
                  id="tplCustomer"
                  placeholder="e.g. Telco-APAC"
                  value={tplCustomer}
                  onChange={(e) => setTplCustomer(e.target.value)}
                />
              </div>
              <Button className="w-full" size="sm" onClick={saveTemplate}>
                <Save className="mr-1.5 h-3.5 w-3.5" /> Save current config
              </Button>
              {tplNote ? <p className="text-xs text-muted-foreground">{tplNote}</p> : null}
              {templates.length ? (
                <div className="max-h-56 space-y-1.5 overflow-y-auto">
                  {templates.map((t) => (
                    <div key={t.id} className="flex items-center justify-between gap-2 rounded-md border px-2.5 py-2">
                      <div className="min-w-0">
                        <button onClick={() => loadTemplate(t)} className="cursor-pointer block truncate text-left text-sm font-medium hover:text-primary">
                          {t.name}
                        </button>
                        <span className="block text-[11px] text-muted-foreground">
                          {[t.customer, t.region].filter(Boolean).join(" · ") || "no customer"}
                          {t.engine ? ` · ${t.engine}` : ""}
                        </span>
                      </div>
                      <button
                        onClick={() => deleteTemplate(t.id, t.name)}
                        className="cursor-pointer text-muted-foreground hover:text-destructive"
                        aria-label={`Delete ${t.name}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">No saved templates yet.</p>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Fleet + results */}
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2">
                <Server className="h-4 w-4 text-primary" /> Current fleet ({currentFleet.length} tier{currentFleet.length === 1 ? "" : "s"})
              </CardTitle>
              <CardDescription>
                Loaded from {data?.inventory.source === "aws-live" ? "AWS via SDK" : "demo inventory"} — edit counts / instance types or fetch live
                data
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid gap-3 md:grid-cols-2">
                {ENGINE_TIERS[engine]?.map((tier) => {
                  const idx = fleet.findIndex((f) => f.tier === tier);
                  const node = idx >= 0 ? fleet[idx] : undefined;
                  const tierInfo = data?.plan.tiers.find((t) => t.tier === tier);
                  return (
                    <div key={tier} className="rounded-md border p-3">
                      <div className="mb-2 flex items-center justify-between">
                        <span className="text-sm font-medium">{tierInfo?.label ?? tier}</span>
                        {node?.cpuUtilPct != null ? (
                          <Badge variant="outline">{node.cpuUtilPct}% avg CPU</Badge>
                        ) : null}
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div className="space-y-1">
                          <Label className="text-[11px] text-muted-foreground">Instance type</Label>
                          <Input
                            className="h-8 text-xs"
                            value={node?.instanceType ?? ""}
                            onChange={(e) => idx >= 0 && updateFleetNode(idx, { instanceType: e.target.value })}
                          />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-[11px] text-muted-foreground">Nodes</Label>
                          <Input
                            className="h-8 text-xs"
                            type="number"
                            value={node?.count ?? 0}
                            onChange={(e) => idx >= 0 && updateFleetNode(idx, { count: Number(e.target.value) })}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>

          {result ? (
            <>
              <div className="grid gap-4 grid-cols-2 xl:grid-cols-4">
                <MetricCard title="Target API RPS" value={fmtCompact(derived?.rps ?? 0)} sub="at peak concurrency" icon={Boxes} iconClass="bg-blue-500/10 text-blue-600" />
                <MetricCard title="Target DB QPS" value={fmtCompact(derived?.qps ?? 0)} sub={`${fmtCompact(derived?.readQps ?? 0)} read / ${fmtCompact(derived?.writeQps ?? 0)} write`} icon={Gauge} iconClass="bg-amber-500/10 text-amber-600" />
                <MetricCard title="Headroom" value={headroomPct + "%"} sub={`ceiling ${derived?.headroomCeilingPct}%`} icon={Layers} iconClass="bg-emerald-500/10 text-emerald-600" />
                <MetricCard
                  title="Net fleet delta"
                  value={(summary?.deltaInstances ?? 0) >= 0 ? `+${summary?.deltaInstances}` : String(summary?.deltaInstances)}
                  sub={`${fmtCurrency(summary?.deltaCostPerHr ?? 0)}/hr vs current`}
                  icon={TrendingUp}
                  iconClass="bg-red-500/10 text-red-600"
                  invertDelta
                />
              </div>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="flex items-center gap-2">
                    <Scale className="h-4 w-4 text-primary" /> Recommended scaling plan
                    <Badge className={RISK[summary?.risk || "healthy"].cls}>{RISK[summary?.risk || "healthy"].label}</Badge>
                  </CardTitle>
                  <CardDescription>
                    {summary?.bottleneck
                      ? `Bottleneck: ${summary.bottleneck}. `
                      : "No tier exceeds the headroom ceiling. "}
                    Current fleet: {fmtCurrency(summary?.currentCostPerHr ?? 0)}/hr → required {fmtCurrency(summary?.requiredCostPerHr ?? 0)}/hr
                  </CardDescription>
                </CardHeader>
                <CardContent className="p-0">
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                          <th className="px-4 py-2 font-medium">Tier</th>
                          <th className="px-4 py-2 font-medium">Instance</th>
                          <th className="px-4 py-2 text-right font-medium">Current</th>
                          <th className="px-4 py-2 text-right font-medium">Required</th>
                          <th className="px-4 py-2 font-medium">Load</th>
                          <th className="px-4 py-2 text-right font-medium">Peak util</th>
                          <th className="px-4 py-2 font-medium">Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {result.tiers.map((t) => {
                          const a = ACTION_STYLE[t.action];
                          const over = (t.currentUtilPct ?? 0) > (derived?.headroomCeilingPct ?? 0);
                          return (
                            <tr key={t.tier} className="border-b hover:bg-muted/40">
                              <td className="px-4 py-2.5">
                                <div className="font-medium">{t.label}</div>
                                <div className="text-[11px] text-muted-foreground">
                                  {t.vcpu} vCPU / {t.memoryGb} GB · {fmtCurrency(t.pricePerHour)}/hr
                                </div>
                              </td>
                              <td className="px-4 py-2.5 font-mono text-xs">{t.instanceType}</td>
                              <td className="px-4 py-2.5 text-right">{t.currentCount}</td>
                              <td className="px-4 py-2.5 text-right font-semibold">{t.requiredInstances}</td>
                              <td className="px-4 py-2.5 text-xs">
                                {fmtCompact(t.load)} {t.loadUnit}
                              </td>
                              <td className="px-4 py-2.5 text-right">
                                <div className={cn("font-semibold", over ? "text-red-600" : "text-emerald-600")}>
                                  {Math.round(t.projectedUtilPct)}%
                                </div>
                                <div className="h-1.5 w-full rounded bg-muted">
                                  <div
                                    className={cn("h-1.5 rounded", over ? "bg-red-500" : "bg-emerald-500")}
                                    style={{ width: `${Math.min(100, t.projectedUtilPct)}%` }}
                                  />
                                </div>
                              </td>
                              <td className="px-4 py-2.5">
                                <Badge className={a.cls}>{a.label}</Badge>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Planner insights</CardTitle>
                </CardHeader>
                <CardContent>
                  <ul className="space-y-1.5 text-sm">
                    {result.insights.filter(Boolean).map((i, idx) => (
                      <li key={idx} className="flex gap-2">
                        <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
                        {i}
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
            </>
          ) : (
            <Card>
              <CardContent>
                <LoadingChart height={200} label="Configure the event and run a plan…" />
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
