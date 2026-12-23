"use client";

import { useEffect, useState } from "react";
import { CalendarClock, Repeat, ShieldCheck, Wallet } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { MetricCard } from "@/components/metric-card";
import { LoadingChart } from "@/components/charts";
import { fmtCurrencyCompact } from "@/lib/format";
import { cn } from "@/lib/utils";

interface Contract {
  name: string;
  plan: string;
  region: string;
  baseFee: number;
  usageFee: number;
  mrr: number;
  termMonths: number;
  start: string;
  renewal: string;
  daysToRenewal: number;
  status: "renewing" | "upcoming" | "active";
  commitment: number;
  commitmentProgress: number;
  autoPay: boolean;
  paymentMethod: string;
  currency: string;
}

const STATUS_STYLE: Record<string, string> = {
  renewing: "bg-amber-500/10 text-amber-600",
  upcoming: "bg-blue-500/10 text-blue-600",
  active: "bg-emerald-500/10 text-emerald-600",
};

export default function SubscriptionsPage() {
  const [contracts, setContracts] = useState<Contract[]>([]);
  const [summary, setSummary] = useState({ active: 0, mrr: 0, annualCommitment: 0, expiring: 0 });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch("/api/billing/contracts")
      .then((r) => r.json())
      .then((d) => {
        setContracts(d.contracts || []);
        setSummary(d.summary || { active: 0, mrr: 0, annualCommitment: 0, expiring: 0 });
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold tracking-tight">Subscriptions & contracts</h1>
        <p className="text-sm text-muted-foreground">Plans, renewal dates and minimum billing commitments</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard title="Active contracts" value={String(summary.active)} sub="current period" icon={ShieldCheck} iconClass="bg-emerald-500/10 text-emerald-600" />
        <MetricCard title="Monthly recurring" value={fmtCurrencyCompact(summary.mrr)} sub="base + usage" icon={Repeat} iconClass="bg-primary/10 text-primary" />
        <MetricCard title="Annual commitment" value={fmtCurrencyCompact(summary.annualCommitment)} sub="minimum billing commitment" icon={Wallet} iconClass="bg-violet-500/10 text-violet-600" />
        <MetricCard title="Renewing in 60d" value={String(summary.expiring)} sub="contracts due for renewal" icon={CalendarClock} iconClass="bg-amber-500/10 text-amber-600" />
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle>Active contracts</CardTitle>
          <CardDescription>Term, renewal and commitment progress per customer</CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <LoadingChart height={200} />
          ) : contracts.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              No active subscription contracts. Real customer contracts will appear here when invoices or subscription data are imported.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="pb-2 pr-4 font-medium">Customer</th>
                    <th className="pb-2 pr-4 font-medium">Plan</th>
                    <th className="pb-2 pr-4 text-right font-medium">MRR</th>
                    <th className="pb-2 pr-4 font-medium">Term</th>
                    <th className="pb-2 pr-4 font-medium">Renewal</th>
                    <th className="pb-2 pr-4 font-medium">Status</th>
                    <th className="pb-2 pr-4 font-medium">Commitment</th>
                    <th className="pb-2 pr-4 font-medium">Payment</th>
                  </tr>
                </thead>
                <tbody>
                  {contracts.map((c) => (
                    <tr key={c.name} className="border-b border-border/60 last:border-0">
                      <td className="py-2.5 pr-4 font-medium">{c.name}</td>
                      <td className="py-2.5 pr-4">
                        <Badge className="bg-slate-500/10 text-slate-600">{c.plan}</Badge>
                      </td>
                      <td className="py-2.5 pr-4 text-right">
                        <span className="font-semibold">{fmtCurrencyCompact(c.mrr)}</span>
                        <span className="block text-[11px] text-muted-foreground">+{fmtCurrencyCompact(c.usageFee)} usage</span>
                      </td>
                      <td className="py-2.5 pr-4 text-muted-foreground">
                        {c.start} · {c.termMonths}mo
                      </td>
                      <td className="py-2.5 pr-4">
                        <span className={cn("font-medium", c.daysToRenewal <= 30 ? "text-amber-600" : "")}>{c.renewal}</span>
                        <span className="block text-[11px] text-muted-foreground">{c.daysToRenewal}d away</span>
                      </td>
                      <td className="py-2.5 pr-4">
                        <Badge className={STATUS_STYLE[c.status]}>{c.status}</Badge>
                      </td>
                      <td className="py-2.5 pr-4">
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 w-24 overflow-hidden rounded-sm bg-muted">
                            <div className="h-full bg-primary" style={{ width: c.commitmentProgress + "%" }} />
                          </div>
                          <span className="text-xs text-muted-foreground">{c.commitmentProgress}%</span>
                        </div>
                        <span className="block text-[11px] text-muted-foreground">{fmtCurrencyCompact(c.commitment)} / yr</span>
                      </td>
                      <td className="py-2.5">
                        <span className={cn("inline-flex items-center gap-1.5 text-xs", c.autoPay ? "text-emerald-600" : "text-muted-foreground")}>
                          <span className={cn("h-1.5 w-1.5 rounded-full", c.autoPay ? "bg-emerald-500" : "bg-slate-400")} />
                          {c.paymentMethod}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
