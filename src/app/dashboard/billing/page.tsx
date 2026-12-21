"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowDownRight, ArrowUpRight, BadgeDollarSign, Gauge, Landmark, Mail, PiggyBank, Receipt, Repeat, RefreshCcw } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { MetricCard } from "@/components/metric-card";
import { LoadingChart, TrendChart } from "@/components/charts";
import { fmtCurrency, fmtCurrencyCompact, fmtPct } from "@/lib/format";
import { cn } from "@/lib/utils";

interface MeteredCustomer {
  customer: string;
  plan: string;
  usageCalls: number;
  includedCalls: number;
  overageCalls: number;
  overageFee: number;
  usageFee: number;
  eventCost: number;
  eventAttributedPct: number;
  sources: number;
  metricDays: number;
}

interface MeteringData {
  period: string;
  byCustomer: MeteredCustomer[];
  totals: {
    usageCalls: number;
    overageCalls: number;
    usageFee: number;
    eventCost: number;
    eventAttributedPct: number;
  };
}

interface DunningItem {
  customer: string;
  invoiceId: string;
  daysPastDue: number;
  reminder: number | null;
  lateFee: number;
  email: string;
  status: string;
}

interface DunningData {
  ok: boolean;
  enabled: boolean;
  overdue: number;
  remindersSent: number;
  lateFeesApplied: number;
  smtp: string;
  items: DunningItem[];
}

interface ChargebackLine {
  customer: string;
  events: number;
  eventCost: number;
  rate: number;
  amount: number;
  invoiceId: string;
}

interface ChargebackData {
  period: string;
  enabled: boolean;
  rate: number;
  byCustomer: ChargebackLine[];
  totals: {
    events: number;
    eventCost: number;
    amount: number;
  };
}

interface Overview {
  summary: {
    mrr: number;
    arr: number;
    mrrDeltaPct: number;
    nrr: number;
    grr: number;
    churnRate: number;
    billedMonth: number;
    paidMonth: number;
    outstanding: number;
    overdue: number;
    overdueCount: number;
    activeCustomers: number;
    newMRR: number;
    expansionMRR: number;
    contractionMRR: number;
    churnedMRR: number;
  };
  trend: Array<{ period: string; base: number; usage: number; total: number; billed: number; customers: number }>;
  movement: Array<{ key: string; label: string; value: number; positive: boolean }>;
  perCustomer: Array<{
    name: string;
    plan: string;
    region: string;
    baseFee: number;
    usageFee: number;
    mrr: number;
    calls: number;
    overageCalls: number;
    costMonth: number;
    grossMargin: number;
    marginPct: number;
    renewal: string;
    daysToRenewal: number;
    status: string;
    paymentMethod: string;
    autoPay: boolean;
    commitment: number;
    commitmentProgress: number;
  }>;
}

export default function BillingPage() {
  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [metering, setMetering] = useState<MeteringData | null>(null);
  const [dunning, setDunning] = useState<DunningData | null>(null);
  const [chargeback, setChargeback] = useState<ChargebackData | null>(null);
  const [regenerating, setRegenerating] = useState(false);
  const [dunningRun, setDunningRun] = useState(false);
  const [charging, setCharging] = useState(false);

  useEffect(() => {
    fetch("/api/billing")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setData(d))
      .catch(() => {})
      .finally(() => setLoading(false));
    fetch("/api/billing/metering")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setMetering(d))
      .catch(() => {});
    fetch("/api/billing/chargeback")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setChargeback(d))
      .catch(() => {});
  }, []);

  const refreshMetering = useCallback(async () => {
    const json = await fetch("/api/billing/metering").then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (json) setMetering(json);
  }, []);

  const refreshChargeback = useCallback(async () => {
    const json = await fetch("/api/billing/chargeback").then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (json) setChargeback(json);
  }, []);

  async function regenerate() {
    setRegenerating(true);
    try {
      await fetch("/api/billing/metering", { method: "POST" });
      await Promise.all([refreshMetering(), refreshChargeback(), fetch("/api/billing").then((r) => (r.ok ? r.json() : null)).then((d) => d && setData(d)).catch(() => {})]);
    } finally {
      setRegenerating(false);
    }
  }

  async function applyChargeback() {
    setCharging(true);
    try {
      await fetch("/api/billing/chargeback", { method: "POST" });
      await Promise.all([refreshChargeback(), refreshMetering(), fetch("/api/billing").then((r) => (r.ok ? r.json() : null)).then((d) => d && setData(d)).catch(() => {})]);
    } finally {
      setCharging(false);
    }
  }

  async function runDunning() {
    setDunningRun(true);
    try {
      const json = await fetch("/api/billing/dunning", { method: "POST" }).then((r) => r.json());
      setDunning(json);
    } finally {
      setDunningRun(false);
    }
  }

  const s = data?.summary;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold tracking-tight">Billing & revenue</h1>
        <p className="text-sm text-muted-foreground">Subscription and metered revenue, retention and gross margin per customer</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard title="MRR" value={fmtCurrencyCompact(s?.mrr || 0)} delta={s?.mrrDeltaPct} sub="monthly recurring revenue" icon={Receipt} iconClass="bg-primary/10 text-primary" />
        <MetricCard title="ARR" value={fmtCurrencyCompact(s?.arr || 0)} sub="annualized recurring revenue" icon={Repeat} iconClass="bg-violet-500/10 text-violet-600" />
        <MetricCard title="Net retention" value={s ? fmtPct(s.nrr) : "—"} sub={`GRR ${s ? fmtPct(s.grr) : "—"}`} icon={PiggyBank} iconClass="bg-emerald-500/10 text-emerald-600" invertDelta={false} />
        <MetricCard title="Churn (MRR)" value={s ? fmtPct(s.churnRate) : "—"} sub={`${s ? fmtCurrencyCompact(s.churnedMRR) : "—"} lost this month`} icon={Landmark} iconClass="bg-red-500/10 text-red-600" invertDelta={false} delta={s?.churnRate != null ? s.churnRate : undefined} deltaLabel="churn" />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="pb-2">
            <CardTitle>Monthly revenue trend</CardTitle>
            <CardDescription>Recurring base vs metered usage, last 6 billing periods</CardDescription>
          </CardHeader>
          <CardContent>
            {!data || !data.trend ? (
              <LoadingChart />
            ) : (
              <TrendChart
                data={data.trend}
                xKey="period"
                height={270}
                format={(v) => fmtCurrencyCompact(v)}
                lines={[
                  { key: "base", name: "Base fees", color: "#2563eb" },
                  { key: "usage", name: "Usage", color: "#7c3aed" },
                  { key: "total", name: "Total MRR", color: "#059669", dashed: true },
                ]}
              />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle>MRR movement</CardTitle>
            <CardDescription>This period vs last</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {(data?.movement ?? []).map((m) => (
              <div key={m.key} className="flex items-center justify-between rounded-lg border border-border/60 px-3 py-2 text-sm">
                <span className="flex items-center gap-2 text-muted-foreground">
                  {m.positive ? <ArrowUpRight className="h-4 w-4 text-emerald-600" /> : <ArrowDownRight className="h-4 w-4 text-red-600" />}
                  {m.label}
                </span>
                <span className={cn("font-semibold", m.positive ? "text-emerald-600" : "text-red-600")}>
                  {m.positive ? "+" : "−"}
                  {fmtCurrencyCompact(m.value)}
                </span>
              </div>
            ))}
            <p className="pt-1 text-xs text-muted-foreground">
              Billed this period <span className="font-semibold text-foreground">{fmtCurrency(s?.billedMonth || 0)}</span> · collected{" "}
              <span className="font-semibold text-emerald-600">{fmtCurrency(s?.paidMonth || 0)}</span>
            </p>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardContent className="p-3">
            <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <BadgeDollarSign className="h-3.5 w-3.5" /> Outstanding
            </p>
            <p className="mt-1 text-lg font-bold">{fmtCurrency(s?.outstanding || 0)}</p>
            <p className="text-[11px] text-muted-foreground">issued + overdue, awaiting payment</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3">
            <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <Landmark className="h-3.5 w-3.5" /> Overdue
            </p>
            <p className="mt-1 text-lg font-bold text-red-600">{fmtCurrency(s?.overdue || 0)}</p>
            <p className="text-[11px] text-muted-foreground">{s?.overdueCount || 0} invoice(s) past due — dunning active</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3">
            <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <Receipt className="h-3.5 w-3.5" /> Active customers
            </p>
            <p className="mt-1 text-lg font-bold">{s?.activeCustomers ?? 0}</p>
            <p className="text-[11px] text-muted-foreground">with a current-period invoice</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle>Revenue & gross margin by customer</CardTitle>
          <CardDescription>MRR (base + usage) vs cost to serve — the unit economics of your book of business</CardDescription>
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
                    <th className="pb-2 pr-4 font-medium">Plan</th>
                    <th className="pb-2 pr-4 text-right font-medium">MRR</th>
                    <th className="pb-2 pr-4 text-right font-medium">Calls</th>
                    <th className="pb-2 pr-4 text-right font-medium">Cost / mo</th>
                    <th className="pb-2 pr-4 text-right font-medium">Gross margin</th>
                    <th className="pb-2 font-medium">Renewal</th>
                  </tr>
                </thead>
                <tbody>
                  {data?.perCustomer ? data.perCustomer.map((c) => (
                    <tr key={c.name} className="border-b border-border/60 last:border-0">
                      <td className="py-2.5 pr-4 font-medium">{c.name}</td>
                      <td className="py-2.5 pr-4">
                        <Badge className="bg-slate-500/10 text-slate-600">{c.plan}</Badge>
                      </td>
                      <td className="py-2.5 pr-4 text-right">
                        <span className="font-semibold">{fmtCurrency(c.mrr)}</span>
                        <span className="block text-[11px] text-muted-foreground">{fmtCurrency(c.baseFee)} base · {fmtCurrency(c.usageFee)} usage</span>
                      </td>
                      <td className="py-2.5 pr-4 text-right text-muted-foreground">{(c.calls / 1e6).toFixed(1)}M</td>
                      <td className="py-2.5 pr-4 text-right text-muted-foreground">{fmtCurrency(c.costMonth)}</td>
                      <td className="py-2.5 pr-4 text-right">
                        <span className={cn("font-semibold", c.grossMargin >= 0 ? "text-emerald-600" : "text-red-600")}>{fmtCurrency(c.grossMargin)}</span>
                        <span className="block text-[11px] text-muted-foreground">{c.marginPct >= 0 ? "+" : ""}{c.marginPct}%</span>
                      </td>
                      <td className="py-2.5 text-right">
                        <span className={cn("text-xs font-medium", c.daysToRenewal <= 30 ? "text-amber-600" : "text-muted-foreground")}>
                          {c.daysToRenewal <= 30 ? "Renewing · " : ""}{c.renewal}
                        </span>
                      </td>
                    </tr>
                  )) : null}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader className="flex flex-col gap-3 space-y-0 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Gauge className="h-4 w-4 text-primary" /> Metered usage
              </CardTitle>
              <CardDescription>
                {metering?.period || "—"} — usage from the real <span className="font-mono">newrelic_metrics</span> ledger vs plan included calls
              </CardDescription>
            </div>
            <button
              onClick={regenerate}
              disabled={regenerating}
              className="cursor-pointer inline-flex items-center gap-2 rounded-md border border-primary/40 bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/20 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <RefreshCcw className="h-3.5 w-3.5" />
              {regenerating ? "Regenerating…" : "Regenerate invoices from usage"}
            </button>
          </CardHeader>
          <CardContent className="p-0">
            {!metering ? (
              <div className="p-4">
                <LoadingChart height={120} />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                      <th className="px-4 py-2 font-medium">Customer</th>
                      <th className="px-4 py-2 text-right font-medium">Metered calls</th>
                      <th className="px-4 py-2 text-right font-medium">Overage</th>
                      <th className="px-4 py-2 text-right font-medium">Usage fee</th>
                      <th className="px-4 py-2 text-right font-medium">Event cost</th>
                      <th className="px-4 py-2 text-right font-medium">Attributed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {metering.byCustomer ? metering.byCustomer.map((c) => (
                      <tr key={c.customer} className="border-b border-border/60 last:border-0">
                        <td className="py-2.5 px-4">
                          <span className="font-medium">{c.customer}</span>
                          <span className="block text-[11px] text-muted-foreground">
                            {c.plan} · {c.metricDays || "—"} day(s) of metrics
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right text-muted-foreground">{(c.usageCalls / 1e6).toFixed(1)}M</td>
                        <td className="px-4 py-2.5 text-right">
                          <span className={cn("font-semibold", c.overageCalls > 0 ? "text-amber-600" : "text-muted-foreground")}>
                            {(c.overageCalls / 1e6).toFixed(1)}M
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right font-semibold">{fmtCurrency(c.usageFee)}</td>
                        <td className="px-4 py-2.5 text-right text-muted-foreground">{fmtCurrency(c.eventCost)}</td>
                        <td className="px-4 py-2.5 text-right">
                          <span className={cn("font-semibold", c.eventAttributedPct > 5 ? "text-red-600" : "text-muted-foreground")}>
                            {c.eventAttributedPct}%
                          </span>
                        </td>
                      </tr>
                    )) : null}
                    {metering.totals ? (
                      <tr className="border-t bg-muted/40">
                        <td className="px-4 py-2.5 font-semibold">Totals</td>
                        <td className="px-4 py-2.5 text-right font-semibold">{(metering.totals.usageCalls / 1e6).toFixed(1)}M</td>
                        <td className="px-4 py-2.5 text-right font-semibold">{(metering.totals.overageCalls / 1e6).toFixed(1)}M</td>
                        <td className="px-4 py-2.5 text-right font-semibold">{fmtCurrency(metering.totals.usageFee)}</td>
                        <td className="px-4 py-2.5 text-right font-semibold">{fmtCurrency(metering.totals.eventCost)}</td>
                        <td className="px-4 py-2.5 text-right font-semibold">{metering.totals.eventAttributedPct}%</td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-col gap-3 space-y-0 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Mail className="h-4 w-4 text-primary" /> Dunning
              </CardTitle>
              <CardDescription>Reminder emails (7/15/25 days) + late fees via the SMTP outbox</CardDescription>
            </div>
            <button
              onClick={runDunning}
              disabled={dunningRun}
              className="cursor-pointer inline-flex items-center gap-2 rounded-md border border-primary/40 bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/20 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Mail className="h-3.5 w-3.5" />
              {dunningRun ? "Running…" : "Run dunning"}
            </button>
          </CardHeader>
          <CardContent className="space-y-3">
            {!dunning ? (
              <p className="text-sm text-muted-foreground">Run dunning to send reminders for overdue invoices and apply late fees.</p>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-md border p-3">
                    <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Overdue</p>
                    <p className="mt-0.5 text-lg font-bold">{dunning.overdue}</p>
                  </div>
                  <div className="rounded-md border p-3">
                    <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Reminders</p>
                    <p className="mt-0.5 text-lg font-bold text-blue-600">{dunning.remindersSent}</p>
                  </div>
                  <div className="rounded-md border p-3">
                    <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Late fees</p>
                    <p className="mt-0.5 text-lg font-bold text-red-600">{dunning.lateFeesApplied}</p>
                  </div>
                  <div className="rounded-md border p-3">
                    <p className="text-[11px] uppercase tracking-wide text-muted-foreground">SMTP</p>
                    <p className="mt-0.5 text-lg font-bold">{dunning.smtp === "configured" ? "Live" : "Queued"}</p>
                  </div>
                </div>
                {dunning.items?.length ? (
                  <div className="max-h-52 overflow-y-auto rounded-md border">
                    <table className="w-full text-sm">
                      <thead className="sticky top-0 bg-background">
                        <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                          <th className="px-3 py-1.5 font-medium">Invoice</th>
                          <th className="px-3 py-1.5 text-right font-medium">Days late</th>
                          <th className="px-3 py-1.5 text-right font-medium">Reminder</th>
                          <th className="px-3 py-1.5 font-medium">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {dunning.items.map((i) => (
                          <tr key={i.invoiceId} className="border-b border-border/60 last:border-0">
                            <td className="px-3 py-1.5">
                              <span className="font-medium">{i.invoiceId}</span>
                              <span className="block text-[11px] text-muted-foreground">{i.customer}</span>
                            </td>
                            <td className="px-3 py-1.5 text-right">{i.daysPastDue}d</td>
                            <td className="px-3 py-1.5 text-right">{i.reminder ? `day ${i.reminder}` : "—"}</td>
                            <td className="px-3 py-1.5">
                              <Badge variant={i.status === "sent" ? "default" : "secondary"} className="text-[10px]">
                                {i.status}
                              </Badge>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-col gap-3 space-y-0 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle className="flex items-center gap-2">
                <BadgeDollarSign className="h-4 w-4 text-primary" /> Anomaly chargeback
                {chargeback ? (
                  <Badge variant={chargeback.enabled ? "default" : "secondary"} className="text-[10px]">
                    {chargeback.enabled ? "enabled" : "disabled"}
                  </Badge>
                ) : null}
              </CardTitle>
              <CardDescription>
                Detected anomalies bill the customer at {chargeback ? `${Math.round(chargeback.rate * 100)}%` : "—"} of measured event cost — flows
                into invoices and dunning
              </CardDescription>
            </div>
            <button
              onClick={applyChargeback}
              disabled={charging || !chargeback?.enabled}
              className="cursor-pointer inline-flex items-center gap-2 rounded-md border border-primary/40 bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/20 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <BadgeDollarSign className="h-3.5 w-3.5" />
              {charging ? "Applying…" : "Apply chargeback to invoices"}
            </button>
          </CardHeader>
          <CardContent className="p-0">
            {!chargeback ? (
              <div className="p-4">
                <LoadingChart height={120} />
              </div>
            ) : chargeback.byCustomer?.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">
                No detected events this period — run an anomaly scan from the correlation page first.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                      <th className="px-4 py-2 font-medium">Customer</th>
                      <th className="px-4 py-2 text-right font-medium">Events</th>
                      <th className="px-4 py-2 text-right font-medium">Event cost</th>
                      <th className="px-4 py-2 text-right font-medium">Rate</th>
                      <th className="px-4 py-2 text-right font-medium">Chargeback</th>
                      <th className="px-4 py-2 font-medium">Invoice</th>
                    </tr>
                  </thead>
                  <tbody>
                    {chargeback.byCustomer ? chargeback.byCustomer.map((c) => (
                      <tr key={c.customer} className="border-b border-border/60 last:border-0">
                        <td className="px-4 py-2.5">
                          <span className="font-medium">{c.customer}</span>
                          <span className="block text-[11px] text-muted-foreground">{c.invoiceId}</span>
                        </td>
                        <td className="px-4 py-2.5 text-right">{c.events}</td>
                        <td className="px-4 py-2.5 text-right text-muted-foreground">{fmtCurrency(c.eventCost)}</td>
                        <td className="px-4 py-2.5 text-right">{Math.round(c.rate * 100)}%</td>
                        <td className="px-4 py-2.5 text-right font-semibold text-red-600">{fmtCurrency(c.amount)}</td>
                        <td className="px-4 py-2.5">
                          <Badge variant="outline" className="text-[10px]">
                            billed
                          </Badge>
                        </td>
                      </tr>
                    )) : null}
                    {chargeback.totals ? (
                    <tr className="border-t bg-muted/40">
                      <td className="px-4 py-2.5 font-semibold">Totals</td>
                      <td className="px-4 py-2.5 text-right font-semibold">{chargeback.totals.events}</td>
                      <td className="px-4 py-2.5 text-right font-semibold">{fmtCurrency(chargeback.totals.eventCost)}</td>
                      <td className="px-4 py-2.5 text-right font-semibold">{Math.round(chargeback.rate * 100)}%</td>
                      <td className="px-4 py-2.5 text-right font-semibold text-red-600">{fmtCurrency(chargeback.totals.amount)}</td>
                      <td className="px-4 py-2.5" />
                    </tr>
                  ) : null}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
