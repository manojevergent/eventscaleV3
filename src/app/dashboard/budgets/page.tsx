"use client";

import { useEffect, useState } from "react";
import { DollarSign, Landmark, Plus, TrendingUp, Trash2, Pencil, AlertTriangle, CheckCircle2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MetricCard } from "@/components/metric-card";
import { LoadingChart, TrendChart } from "@/components/charts";
import { SetTitle } from "@/components/set-title";
import { toast } from "sonner";
import { fmtCurrency, fmtCurrencyCompact, fmtPct } from "@/lib/format";
import { cn } from "@/lib/utils";

interface Budget {
  id: string;
  name: string;
  scope: string;
  team: string;
  amount: number;
  mtdSpend: number;
  forecast: number;
  spendPct: number;
  forecastPct: number;
  burnRate: number;
  status: "on-track" | "at-risk" | "over";
  projectedOverspend: number;
  daysElapsed: number;
  daysInMonth: number;
  series: Array<{ date: string; spend: number; budget: number }>;
}

const statusMeta: Record<Budget["status"], { label: string; badge: "default" | "secondary" | "destructive"; color: string; bar: string }> = {
  "on-track": { label: "On track", badge: "default", color: "text-emerald-600", bar: "bg-emerald-500" },
  "at-risk": { label: "At risk", badge: "secondary", color: "text-amber-600", bar: "bg-amber-500" },
  over: { label: "Over budget", badge: "destructive", color: "text-red-600", bar: "bg-red-500" },
};

export default function BudgetsPage() {
  const [budgets, setBudgets] = useState<Budget[]>([]);
  const [summary, setSummary] = useState({ totalBudget: 0, totalSpend: 0, totalForecast: 0, atRisk: 0 });
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Budget | null>(null);
  const [detail, setDetail] = useState<Budget | null>(null);
  const [form, setForm] = useState({ name: "", team: "Engineering", scope: "team", amount: "5000" });

  async function load() {
    const json = await fetch("/api/budgets").then((r) => r.json());
    setBudgets(json.budgets || []);
    setSummary(json.summary || { totalBudget: 0, totalSpend: 0, totalForecast: 0, atRisk: 0 });
    setLoading(false);
  }

  useEffect(() => {
    load().catch(() => setLoading(false));
  }, []);

  async function saveBudget() {
    const body = {
      id: editing?.id,
      name: form.name,
      team: form.team,
      scope: form.scope,
      amount: Number(form.amount) || 0,
    };
    try {
      const res = await fetch("/api/budgets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error("Save failed");
      setOpen(false);
      setEditing(null);
      await load();
      toast.success(editing ? "Budget updated" : "Budget created", { description: body.name });
    } catch (err) {
      toast.error("Save failed", { description: String(err) });
    }
  }

  async function remove(id: string) {
    try {
      const res = await fetch("/api/budgets", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      if (!res.ok) throw new Error("Delete failed");
      if (detail?.id === id) setDetail(null);
      await load();
      toast.success("Budget deleted");
    } catch (err) {
      toast.error("Delete failed", { description: String(err) });
    }
  }

  return (
    <div className="space-y-6">
      <SetTitle title="Budgets" />
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Budgets</h1>
          <p className="text-sm text-muted-foreground">Set spend budgets, track burn rate and forecasted overruns</p>
        </div>
        <Button
          onClick={() => {
            setEditing(null);
            setForm({ name: "", team: "Engineering", scope: "team", amount: "5000" });
            setOpen(true);
          }}
        >
          <Plus className="mr-1.5 h-4 w-4" /> New budget
        </Button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard title="Total budgeted" value={fmtCurrencyCompact(summary.totalBudget)} sub="monthly across teams" icon={Landmark} iconClass="bg-primary/10 text-primary" />
        <MetricCard title="Spent MTD" value={fmtCurrencyCompact(summary.totalSpend)} delta={summary.totalBudget ? Math.round((summary.totalSpend / summary.totalBudget) * 100) : null} deltaLabel="of budget used" icon={DollarSign} iconClass="bg-violet-500/10 text-violet-600" />
        <MetricCard title="Forecast month" value={fmtCurrencyCompact(summary.totalForecast)} delta={summary.totalBudget ? Math.round((summary.totalForecast / summary.totalBudget) * 100) : null} deltaLabel="projected vs budget" icon={TrendingUp} iconClass="bg-amber-500/10 text-amber-600" />
        <MetricCard title="Budgets at risk" value={String(summary.atRisk)} sub="at-risk or over budget" icon={AlertTriangle} iconClass="bg-red-500/10 text-red-600" />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {loading ? (
          <Card className="md:col-span-2"><LoadingChart height={200} label="Loading budgets…" /></Card>
        ) : (
          budgets.map((b) => {
            const meta = statusMeta[b.status];
            const pct = Math.min(100, b.spendPct);
            return (
              <Card key={b.id} className="cursor-pointer transition-colors hover:border-primary/40" onClick={() => setDetail(b)}>
                <CardHeader className="pb-2">
                  <div className="flex items-start justify-between">
                    <div>
                      <CardTitle className="text-base">{b.name}</CardTitle>
                      <CardDescription>
                        {b.team} · {b.scope === "all" ? "whole company" : "team scope"} · {fmtCurrency(b.amount)}/mo
                      </CardDescription>
                    </div>
                    <Badge variant={meta.badge} className={meta.color}>{meta.label}</Badge>
                  </div>
                </CardHeader>
                <CardContent className="space-y-2.5">
                  <div className="flex items-baseline justify-between text-sm">
                    <span className="text-muted-foreground">
                      Spent <span className="font-semibold text-foreground">{fmtCurrency(b.mtdSpend)}</span>
                      <span className="text-xs"> / forecast {fmtCurrency(b.forecast)}</span>
                    </span>
                    <span className={cn("font-semibold", meta.color)}>{fmtPct(b.spendPct, 1)}</span>
                  </div>
                  <div className="h-2.5 w-full overflow-hidden rounded-sm bg-muted">
                    <div className={cn("h-full transition-all", meta.bar)} style={{ width: pct + "%" }} />
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                    <span>
                      {b.status === "over" ? (
                        <span className="inline-flex items-center gap-1 text-red-600"><AlertTriangle className="h-3 w-3" /> {fmtCurrency(b.projectedOverspend)} projected over</span>
                      ) : b.status === "at-risk" ? (
                        <span className="inline-flex items-center gap-1 text-amber-600"><AlertTriangle className="h-3 w-3" /> {fmtCurrency(b.projectedOverspend || 0)} overrun projected</span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-emerald-600"><CheckCircle2 className="h-3 w-3" /> within budget</span>
                      )}
                    </span>
                    <span>burn {b.burnRate.toFixed(2)}×</span>
                    <span className="flex items-center gap-1">
                      <button
                        className="cursor-pointer rounded p-1 hover:bg-muted"
                        title="Edit"
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditing(b);
                          setForm({ name: b.name, team: b.team, scope: b.scope, amount: String(b.amount) });
                          setOpen(true);
                        }}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        className="cursor-pointer rounded p-1 text-red-500 hover:bg-red-500/10"
                        title="Delete"
                        onClick={(e) => {
                          e.stopPropagation();
                          remove(b.id);
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </span>
                  </div>
                </CardContent>
              </Card>
            );
          })
        )}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing ? "Edit budget" : "New budget"}</DialogTitle>
            <DialogDescription>Set the monthly spend limit for a team or scope.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div>
              <Label>Budget name</Label>
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Engineering infra budget" />
            </div>
            <div>
              <Label>Team / owner</Label>
              <Input value={form.team} onChange={(e) => setForm({ ...form, team: e.target.value })} placeholder="Engineering" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Scope</Label>
                <select
                  value={form.scope}
                  onChange={(e) => setForm({ ...form, scope: e.target.value })}
                  className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                >
                  <option value="team">Team</option>
                  <option value="all">Company</option>
                </select>
              </div>
              <div>
                <Label>Monthly amount (USD)</Label>
                <Input type="number" min={0} value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={saveBudget} disabled={!form.name || !form.amount}>{editing ? "Save changes" : "Create budget"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!detail} onOpenChange={(o) => !o && setDetail(null)}>
        <DialogContent className="max-w-2xl">
          {detail ? (
            <>
              <DialogHeader>
                <DialogTitle>{detail.name}</DialogTitle>
                <DialogDescription>
                  {fmtCurrency(detail.amount)}/mo · {detail.team} · spent {fmtCurrency(detail.mtdSpend)} of {fmtCurrency(detail.amount)} ({fmtPct(detail.spendPct, 1)}) · forecast {fmtCurrency(detail.forecast)}
                </DialogDescription>
              </DialogHeader>
              <div className="h-56">
                <TrendChart
                  data={detail.series}
                  xKey="date"
                  height={220}
                  format={fmtCurrency}
                  lines={[
                    { key: "spend", name: "Spend", color: "#2563eb" },
                    { key: "budget", name: "Budget/day", color: "#7c3aed", dashed: true },
                  ]}
                />
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
