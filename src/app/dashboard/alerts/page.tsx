"use client";

import { useEffect, useState } from "react";
import { Activity, Bell, Mail, MessageSquare, Pencil, Play, Plus, Trash2, type LucideIcon } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MetricCard } from "@/components/metric-card";
import { LoadingChart } from "@/components/charts";
import { SetTitle } from "@/components/set-title";
import { toast } from "sonner";
import { fmtDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

interface Rule {
  id: string;
  name: string;
  metric: string;
  operator: string;
  threshold: number;
  windowMin: number;
  severity: string;
  channels: string[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  lastFired: string | null;
  fireCount: number;
}

interface AlertEvent {
  id: string;
  ruleId: string;
  ruleName: string;
  severity: string;
  metric: string;
  value: string;
  rawValue: number;
  message: string;
  firedAt: string;
  resolvedAt: string | null;
  status: "active" | "resolved";
  delivery: Record<string, boolean>;
}

interface Metrics {
  totalEvents: number;
  active: AlertEvent[];
  fired24h: number;
  fired7d: number;
  enabledRules: number;
  totalRules: number;
  bySeverity: Record<string, number>;
  channels: Record<string, { ok: number; fail: number }>;
}

const METRIC_LABEL: Record<string, string> = {
  "cost.budget": "Budget utilization",
  "cost.daily": "Daily spend",
  "cost.anomaly": "Cost anomaly",
  "latency.p95": "Latency p95",
  "error.rate": "Error rate",
  "metric.disk_util": "Disk utilization",
};

const CHANNEL_ICON: Record<string, LucideIcon> = {
  slack: MessageSquare,
  email: Mail,
  pagerduty: Bell,
};

const DEFAULT_FORM = {
  id: "",
  name: "",
  metric: "cost.budget",
  operator: "gte",
  threshold: "90",
  windowMin: "60",
  severity: "medium",
  channels: ["email", "slack"] as string[],
  enabled: true,
};

export default function AlertsPage() {
  const [rules, setRules] = useState<Rule[]>([]);
  const [events, setEvents] = useState<AlertEvent[]>([]);
  const [summary, setSummary] = useState<Metrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [scanNote, setScanNote] = useState("");
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Rule | null>(null);
  const [form, setForm] = useState(DEFAULT_FORM);

  async function load() {
    const [rulesRes, eventsRes] = await Promise.all([fetch("/api/alert-rules"), fetch("/api/alert-events")]);
    const rulesJson = await rulesRes.json();
    const eventsJson = await eventsRes.json();
    setRules(rulesJson.rules || []);
    setEvents(eventsJson.events || []);
    setSummary(eventsJson.summary || null);
    setLoading(false);
  }

  useEffect(() => {
    load().catch(() => setLoading(false));
  }, []);

  async function runScan() {
    setScanning(true);
    setScanNote("");
    try {
      const res = await fetch("/api/alert-rules/scan", { method: "POST" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Scan failed");
      setScanNote(`${json.evaluated} rules evaluated · ${json.fired} fired · ${json.resolved} resolved · ${json.delivered} deliveries`);
      toast.success("Alert scan complete", {
        description: `${json.evaluated} evaluated · ${json.fired} fired · ${json.delivered} delivered`,
      });
      await load();
    } catch (err) {
      setScanNote("Scan failed: " + String(err));
      toast.error("Scan failed", { description: String(err) });
    } finally {
      setScanning(false);
    }
  }

  function openNew() {
    setEditing(null);
    setForm({ ...DEFAULT_FORM, channels: ["email", "slack"] });
    setOpen(true);
  }

  function openEdit(r: Rule) {
    setEditing(r);
    setForm({
      id: r.id,
      name: r.name,
      metric: r.metric,
      operator: r.operator,
      threshold: String(r.threshold),
      windowMin: String(r.windowMin),
      severity: r.severity,
      channels: [...r.channels],
      enabled: r.enabled,
    });
    setOpen(true);
  }

  async function saveRule() {
    const body = {
      id: form.id || undefined,
      name: form.name,
      metric: form.metric,
      operator: form.operator,
      threshold: Number(form.threshold) || 0,
      windowMin: Number(form.windowMin) || 15,
      severity: form.severity,
      channels: form.channels,
      enabled: form.enabled,
    };
    try {
      const res = await fetch("/api/alert-rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Save failed");
      setOpen(false);
      await load();
      toast.success(form.id ? "Rule updated" : "Rule created", { description: json.rule?.name || form.name });
    } catch (err) {
      toast.error("Save failed", { description: String(err) });
    }
  }

  async function toggle(r: Rule) {
    try {
      const res = await fetch("/api/alert-rules", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: r.id, enabled: !r.enabled }),
      });
      if (!res.ok) throw new Error("Toggle failed");
      await load();
      toast.success(r.enabled ? "Rule disabled" : "Rule enabled", { description: r.name });
    } catch (err) {
      toast.error("Toggle failed", { description: String(err) });
    }
  }

  async function remove(id: string) {
    try {
      const res = await fetch("/api/alert-rules?id=" + encodeURIComponent(id), { method: "DELETE" });
      if (!res.ok) throw new Error("Delete failed");
      await load();
      toast.success("Rule deleted");
    } catch (err) {
      toast.error("Delete failed", { description: String(err) });
    }
  }

  async function resolve(id: string) {
    try {
      const res = await fetch("/api/alert-events", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      if (!res.ok) throw new Error("Resolve failed");
      await load();
      toast.success("Alert resolved");
    } catch (err) {
      toast.error("Resolve failed", { description: String(err) });
    }
  }

  function toggleChannel(ch: string) {
    setForm((f) => ({
      ...f,
      channels: f.channels.includes(ch) ? f.channels.filter((c) => c !== ch) : [...f.channels, ch],
    }));
  }

  const activeCount = summary?.active.length ?? events.filter((e) => e.status === "active").length;

  return (
    <div className="space-y-6">
      <SetTitle title="Alerts" />
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Alerts</h1>
          <p className="text-sm text-muted-foreground">
            Evaluate alert rules against live cost, latency, error and anomaly data, and route to Slack or email
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={runScan} disabled={scanning}>
            <Play className={cn("mr-1.5 h-4 w-4", scanning && "animate-pulse")} /> {scanning ? "Scanning…" : "Run scan"}
          </Button>
          <Button onClick={openNew}>
            <Plus className="mr-1.5 h-4 w-4" /> New rule
          </Button>
        </div>
      </div>

      {scanNote && (
        <div className="rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm text-primary">{scanNote}</div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard title="Active alerts" value={String(activeCount)} sub="currently firing" icon={Bell} iconClass="bg-red-500/10 text-red-600" />
        <MetricCard title="Fired last 24h" value={String(summary?.fired24h ?? "—")} sub="alert events triggered" icon={Activity} iconClass="bg-amber-500/10 text-amber-600" />
        <MetricCard title="Fired last 7d" value={String(summary?.fired7d ?? "—")} sub="rolling week" icon={Play} iconClass="bg-sky-500/10 text-sky-600" />
        <MetricCard
          title="Enabled rules"
          value={`${summary?.enabledRules ?? "—"} / ${summary?.totalRules ?? "—"}`}
          sub="monitoring now"
          icon={Bell}
          iconClass="bg-emerald-500/10 text-emerald-600"
        />
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Rules</CardTitle>
          <CardDescription>Conditions evaluated on every scan; a rule stays firing until the value recovers.</CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <LoadingChart height={140} label="Loading rules…" />
          ) : rules.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">No rules yet — create one to start monitoring.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="pb-2 pr-3 font-medium">Rule</th>
                    <th className="pb-2 pr-3 font-medium">Condition</th>
                    <th className="pb-2 pr-3 font-medium">Severity</th>
                    <th className="pb-2 pr-3 font-medium">Channels</th>
                    <th className="pb-2 pr-3 font-medium">Window</th>
                    <th className="pb-2 pr-3 font-medium">Last fired</th>
                    <th className="pb-2 pr-3 font-medium">Fires</th>
                    <th className="pb-2 font-medium">Enabled</th>
                  </tr>
                </thead>
                <tbody>
                  {rules.map((r) => (
                    <tr key={r.id} className="border-b border-muted/60 last:border-0">
                      <td className="py-2.5 pr-3">
                        <div className="flex items-center gap-2">
                          <span className="font-medium">{r.name}</span>
                          <button className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-muted" title="Edit" onClick={() => openEdit(r)}>
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button className="cursor-pointer rounded p-1 text-red-500 hover:bg-red-500/10" title="Delete" onClick={() => remove(r.id)}>
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                      <td className="py-2.5 pr-3 text-muted-foreground">
                        {METRIC_LABEL[r.metric] || r.metric} <span className="text-foreground">{r.operator}</span>{" "}
                        <span className="font-semibold text-foreground">{r.threshold}</span>
                      </td>
                      <td className="py-2.5 pr-3"><SeverityPill sev={r.severity} /></td>
                      <td className="py-2.5 pr-3">
                        <div className="flex gap-1">
                          {r.channels.length === 0 ? (
                            <span className="text-xs text-muted-foreground">none</span>
                          ) : (
                            r.channels.map((ch) => {
                              const Icon = CHANNEL_ICON[ch];
                              return Icon ? (
                                <span key={ch} className="flex h-6 w-6 items-center justify-center rounded bg-muted" title={ch}>
                                  <Icon className="h-3 w-3" />
                                </span>
                              ) : null;
                            })
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 pr-3 text-muted-foreground">{r.windowMin}m</td>
                      <td className="py-2.5 pr-3">{r.lastFired ? fmtDateTime(r.lastFired) : <span className="text-muted-foreground">never</span>}</td>
                      <td className="py-2.5 pr-3">{r.fireCount}</td>
                      <td className="py-2.5">
                        <button
                          onClick={() => toggle(r)}
                          className={cn(
                            "relative h-5 w-9 cursor-pointer rounded-full transition-colors",
                            r.enabled ? "bg-emerald-500" : "bg-muted"
                          )}
                          title={r.enabled ? "Enabled" : "Disabled"}
                        >
                          <span
                            className={cn(
                              "absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all",
                              r.enabled ? "left-4.5" : "left-0.5"
                            )}
                          />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Alert history</CardTitle>
          <CardDescription>Every fired event, its delivery outcome and current state.</CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <LoadingChart height={140} label="Loading events…" />
          ) : events.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              No alert events yet — run a scan to evaluate your rules against live data.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="pb-2 pr-3 font-medium">Time</th>
                    <th className="pb-2 pr-3 font-medium">Rule</th>
                    <th className="pb-2 pr-3 font-medium">Severity</th>
                    <th className="pb-2 pr-3 font-medium">Observed</th>
                    <th className="pb-2 pr-3 font-medium">Message</th>
                    <th className="pb-2 pr-3 font-medium">Delivery</th>
                    <th className="pb-2 pr-3 font-medium">Status</th>
                    <th className="pb-2 font-medium" />
                  </tr>
                </thead>
                <tbody>
                  {events.map((e) => (
                    <tr key={e.id} className="border-b border-muted/60 align-top last:border-0">
                      <td className="py-2.5 pr-3 whitespace-nowrap text-muted-foreground">{fmtDateTime(e.firedAt)}</td>
                      <td className="py-2.5 pr-3 font-medium">{e.ruleName}</td>
                      <td className="py-2.5 pr-3"><SeverityPill sev={e.severity} /></td>
                      <td className="py-2.5 pr-3 font-semibold">{e.value}</td>
                      <td className="py-2.5 pr-3 max-w-xs truncate text-muted-foreground" title={e.message}>{e.message}</td>
                      <td className="py-2.5 pr-3">
                        <div className="flex flex-wrap gap-1">
                          {Object.entries(e.delivery).length === 0 ? (
                            <span className="text-xs text-muted-foreground">—</span>
                          ) : (
                            Object.entries(e.delivery).map(([ch, ok]) => (
                              <Badge key={ch} variant={ok ? "default" : "outline"} className={cn(ok ? "bg-emerald-500/10 text-emerald-700" : "text-muted-foreground")}>
                                {ch} {ok ? "✓" : "✗"}
                              </Badge>
                            ))
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 pr-3"><StatusPill status={e.status} /></td>
                      <td className="py-2.5 text-right">
                        {e.status === "active" ? (
                          <Button size="sm" variant="outline" onClick={() => resolve(e.id)}>Resolve</Button>
                        ) : (
                          <span className="text-xs text-muted-foreground">{e.resolvedAt ? fmtDateTime(e.resolvedAt) : ""}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing ? "Edit rule" : "New alert rule"}</DialogTitle>
            <DialogDescription>Set the metric, condition and delivery channels for this alert.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div>
              <Label>Rule name</Label>
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="High latency p95" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Metric</Label>
                <select
                  value={form.metric}
                  onChange={(e) => setForm({ ...form, metric: e.target.value })}
                  className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                >
                  {Object.entries(METRIC_LABEL).map(([id, label]) => (
                    <option key={id} value={id}>{label}</option>
                  ))}
                </select>
              </div>
              <div>
                <Label>Severity</Label>
                <select
                  value={form.severity}
                  onChange={(e) => setForm({ ...form, severity: e.target.value })}
                  className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                >
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="critical">Critical</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <Label>Operator</Label>
                <select
                  value={form.operator}
                  onChange={(e) => setForm({ ...form, operator: e.target.value })}
                  className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                >
                  <option value="gt">&gt;</option>
                  <option value="gte">≥</option>
                  <option value="lt">&lt;</option>
                  <option value="lte">≤</option>
                  <option value="eq">=</option>
                </select>
              </div>
              <div>
                <Label>Threshold</Label>
                <Input type="number" value={form.threshold} onChange={(e) => setForm({ ...form, threshold: e.target.value })} />
              </div>
              <div>
                <Label>Window (min)</Label>
                <Input type="number" value={form.windowMin} onChange={(e) => setForm({ ...form, windowMin: e.target.value })} />
              </div>
            </div>
            <div>
              <Label>Channels</Label>
              <div className="mt-1.5 flex flex-wrap gap-3">
                {Object.entries(CHANNEL_ICON).map(([ch, Icon]) => (
                  <label key={ch} className="flex cursor-pointer items-center gap-1.5 text-sm">
                    <input
                      type="checkbox"
                      checked={form.channels.includes(ch)}
                      onChange={() => toggleChannel(ch)}
                      className="h-4 w-4 rounded border-input accent-primary"
                    />
                    <Icon className="h-3.5 w-3.5" />
                    <span className="capitalize">{ch}</span>
                  </label>
                ))}
              </div>
            </div>
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} className="h-4 w-4 rounded border-input accent-primary" />
              Enabled
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={saveRule} disabled={!form.name}>{editing ? "Save changes" : "Create rule"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function SeverityPill({ sev }: { sev: string }) {
  const map: Record<string, string> = {
    critical: "bg-red-500/10 text-red-600 border-red-500/30",
    high: "bg-orange-500/10 text-orange-600 border-orange-500/30",
    medium: "bg-amber-500/10 text-amber-600 border-amber-500/30",
    low: "bg-sky-500/10 text-sky-600 border-sky-500/30",
  };
  return (
    <span className={cn("inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-semibold capitalize", map[sev] || map.medium)}>
      {sev}
    </span>
  );
}

function StatusPill({ status }: { status: "active" | "resolved" }) {
  return status === "active" ? (
    <span className="inline-flex items-center rounded-md border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-xs font-semibold capitalize text-red-600">
      active
    </span>
  ) : (
    <span className="inline-flex items-center rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-xs font-semibold capitalize text-emerald-600">
      resolved
    </span>
  );
}
