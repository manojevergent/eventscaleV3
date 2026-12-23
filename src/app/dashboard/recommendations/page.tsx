"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, DollarSign, Lightbulb, PiggyBank, Sparkles, X } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { MetricCard } from "@/components/metric-card";
import { AwsServiceIcon } from "@/components/aws-service-icon";
import { BarsChart, LoadingChart } from "@/components/charts";
import { ThreeDimensionalBarChart } from "@/components/ui/3d-bars-chart";
import { fmtCurrency, fmtCurrencyCompact } from "@/lib/format";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

type Category = "right-size" | "stop" | "delete" | "storage" | "savings-plan" | "compute";

interface Recommendation {
  id: string;
  title: string;
  description: string;
  category: Category;
  accountId?: string;
  resourceId: string;
  resourceType: string;
  service: string;
  accountName: string;
  region: string;
  monthlySavings: number;
  annualSavings: number;
  confidence: number;
  action: string;
  impact: "high" | "medium" | "low";
}

const categoryMeta: Record<Category, { label: string; color: string; badge: string }> = {
  "right-size": { label: "Right-size", color: "#0891b2", badge: "bg-cyan-500/10 text-cyan-600" },
  stop: { label: "Stop idle", color: "#d97706", badge: "bg-amber-500/10 text-amber-600" },
  delete: { label: "Delete", color: "#dc2626", badge: "bg-red-500/10 text-red-600" },
  storage: { label: "Storage", color: "#64748b", badge: "bg-slate-500/10 text-slate-600" },
  "savings-plan": { label: "Savings plan", color: "#7c3aed", badge: "bg-violet-500/10 text-violet-600" },
  compute: { label: "Compute", color: "#059669", badge: "bg-emerald-500/10 text-emerald-600" },
};

export default function RecommendationsPage() {
  const [data, setData] = useState<{ recommendations: Recommendation[]; summary: { monthlySavings: number; annualSavings: number; shareOfSpend: number } } | null>(null);
  const [loading, setLoading] = useState(true);
  async function executeRemediation(rec: Recommendation) {
    try {
      const res = await fetch("/api/recommendations/remediate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recommendationId: rec.id, action: rec.category === "stop" ? "stop" : rec.action, resourceId: rec.resourceId, accountId: rec.accountId }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Remediation failed");
      toast.success("Queued for approval", { description: json.message });
      loadRemediations();
    } catch (e: unknown) {
      toast.error("Remediation request failed", { description: e instanceof Error ? e.message : "Unknown error" });
    }
  }
  const [remediations, setRemediations] = useState<Array<Record<string, string>>>([]);
  async function loadRemediations() {
    try {
      const json = await (await fetch("/api/remediations")).json();
      setRemediations(json.items || []);
    } catch {
      setRemediations([]);
    }
  }
  useEffect(() => {
    loadRemediations();
  }, []);
  const [status, setStatus] = useState<Record<string, "open" | "applied" | "dismissed">>({});
  const [category, setCategory] = useState<"all" | Category>("all");

  useEffect(() => {
    fetch("/api/recommendations")
      .then((r) => r.json())
      .then(setData)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const filtered = useMemo(() => {
    const recs = data?.recommendations || [];
    const active = recs.filter((r) => status[r.id] !== "dismissed");
    return category === "all" ? active : active.filter((r) => r.category === category);
  }, [data, category, status]);

  const chartData = useMemo(() => {
    const byCat: Record<string, number> = {};
    for (const r of data?.recommendations || []) if (status[r.id] !== "dismissed") byCat[r.category] = (byCat[r.category] || 0) + r.monthlySavings;
    return Object.entries(byCat).map(([k, v]) => ({ name: categoryMeta[k as Category].label, value: Math.round(v) }));
  }, [data, status]);

  const appliedCount = Object.values(status).filter((s) => s === "applied").length;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold tracking-tight">Cost recommendations</h1>
        <p className="text-sm text-muted-foreground">Automated FinOps suggestions to reduce waste and optimize cloud spend</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard title="Potential savings / mo" value={fmtCurrencyCompact(data?.summary.monthlySavings || 0)} sub="across all open items" icon={PiggyBank} iconClass="bg-emerald-500/10 text-emerald-600" />
        <MetricCard title="Annual savings" value={fmtCurrencyCompact(data?.summary.annualSavings || 0)} sub="if fully implemented" icon={DollarSign} iconClass="bg-primary/10 text-primary" />
        <MetricCard title="Open recommendations" value={String(filtered.length)} delta={appliedCount ? appliedCount : null} deltaLabel="applied" icon={Lightbulb} iconClass="bg-violet-500/10 text-violet-600" />
        <MetricCard title="Share of monthly spend" value={data ? data.summary.shareOfSpend + "%" : "—"} sub="recoverable spend" icon={Sparkles} iconClass="bg-amber-500/10 text-amber-600" />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle>Savings by category</CardTitle>
            <CardDescription>Monthly USD</CardDescription>
          </CardHeader>
          <CardContent>
            {!data ? <LoadingChart height={200} /> : <ThreeDimensionalBarChart data={chartData} height={200} format={fmtCurrency} />}
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader className="pb-2">
            <CardTitle>Open items</CardTitle>
            <CardDescription>Click to apply or dismiss — sorted by savings impact</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="mb-3 flex flex-wrap gap-1.5">
              {(["all", ...Object.keys(categoryMeta)] as Array<"all" | Category>).map((c) => (
                <button
                  key={c}
                  onClick={() => setCategory(c)}
                  className={cn(
                    "cursor-pointer rounded-sm px-2.5 py-1 text-xs font-medium transition-colors",
                    category === c ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-muted/70"
                  )}
                >
                  {c === "all" ? "All" : categoryMeta[c].label}
                </button>
              ))}
            </div>
            <div className="space-y-2.5">
              {loading ? (
                <LoadingChart height={200} label="Scanning infrastructure…" />
              ) : filtered.length === 0 ? (
                <p className="py-10 text-center text-sm text-muted-foreground">No recommendations in this view</p>
              ) : (
                filtered.map((r) => {
                  const meta = categoryMeta[r.category];
                  const st = status[r.id] || "open";
                  return (
                    <div key={r.id} className={cn("flex items-start justify-between gap-4 rounded-lg border p-3", st === "applied" && "border-emerald-500/40 bg-emerald-500/5")}>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className={cn("text-sm font-semibold", st === "applied" && "line-through opacity-60")}>{r.title}</p>
                          <Badge className={meta.badge}>{meta.label}</Badge>
                          {st === "applied" ? <Badge variant="default">applied</Badge> : null}
                        </div>
                        <p className="mt-0.5 text-xs text-muted-foreground">{r.description}</p>
                        <p className="mt-1.5 flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                          <span>{r.resourceType}</span>
                          <span>·</span>
                          <span className="inline-flex items-center gap-1">
                            <AwsServiceIcon service={r.service} size={13} />
                            {r.service}
                          </span>
                          <span>· {r.accountName} · {r.region}</span>
                        </p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="text-sm font-bold text-emerald-600">-{fmtCurrency(r.monthlySavings)}/mo</p>
                        <p className="text-[11px] text-muted-foreground">{fmtCurrency(r.annualSavings)}/yr</p>
                        <div className="mt-1.5 flex items-center justify-end gap-1.5">
                          <Badge variant="outline" className="text-[10px]">{r.confidence}% conf</Badge>
                          {st === "open" ? (
                            <div className="flex gap-1">
                              <button className="cursor-pointer rounded-sm bg-emerald-500 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-emerald-600" onClick={() => setStatus((p) => ({ ...p, [r.id]: "applied" }))}>
                                <Check className="mr-0.5 inline h-3 w-3" />Apply
                              </button>
                              <button className="cursor-pointer rounded-sm bg-primary px-2 py-0.5 text-[11px] font-medium text-primary-foreground hover:bg-primary/90" onClick={() => executeRemediation(r)}>
                                Request fix
                              </button>
                              <button className="cursor-pointer rounded-sm bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-muted/70" onClick={() => setStatus((p) => ({ ...p, [r.id]: "dismissed" }))}>
                                <X className="mr-0.5 inline h-3 w-3" />Dismiss
                              </button>
                            </div>
                          ) : (
                            <button
                              className="cursor-pointer rounded-sm bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-muted/70"
                              onClick={() => setStatus((p) => ({ ...p, [r.id]: "open" }))}
                            >
                              Undo
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Remediation queue</CardTitle>
          <CardDescription>Two-person control: requester cannot approve. Execute only after approve. Stop applies to EC2 instance IDs (i-…).</CardDescription>
        </CardHeader>
        <CardContent>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground">
                <th className="py-2">Resource</th>
                <th>Status</th>
                <th>Requested by</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {remediations.map((row) => (
                <tr key={row.id} className="border-b">
                  <td className="py-2">{row.resource_id}</td>
                  <td>{row.status}</td>
                  <td>{row.requested_by}</td>
                  <td className="text-right">
                    {row.status === "pending" ? (
                      <Button size="sm" variant="outline" onClick={async () => {
                        const json = await (await fetch("/api/remediations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: "approve", id: row.id }) })).json();
                        if (!json.ok) toast.error(json.error);
                        else toast.success("Approved");
                        loadRemediations();
                      }}>Approve</Button>
                    ) : null}
                    {row.status === "approved" ? (
                      <Button size="sm" onClick={async () => {
                        const json = await (await fetch("/api/remediations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: "execute", id: row.id }) })).json();
                        if (!json.ok) toast.error(json.error);
                        else toast.success(json.detail || "Executed");
                        loadRemediations();
                      }}>Execute</Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}
