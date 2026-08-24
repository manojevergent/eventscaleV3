"use client";

import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { MetricCard } from "@/components/metric-card";
import { ShieldCheck, PiggyBank, Gauge } from "lucide-react";
import { SetTitle } from "@/components/set-title";
import { fmtCurrency, fmtPct } from "@/lib/format";

interface CommitmentRow {
  id: string;
  account_id: string;
  kind: string;
  coverage_pct: number;
  utilized_pct: number;
  on_demand_cost: number;
}

interface RecommendationRow {
  id: string;
  account_id: string;
  commitment_type: string;
  service: string;
  payment_option: string;
  term: string;
  recommended_hourly_commitment: number;
  estimated_monthly_savings: number;
  estimated_savings_pct: number;
  upfront_cost: number;
  current_on_demand_spend: number;
}

export default function CommitmentsPage() {
  const [items, setItems] = useState<CommitmentRow[]>([]);
  const [recommendations, setRecommendations] = useState<RecommendationRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);

  async function load() {
    const res = await fetch("/api/commitments");
    const json = await res.json();
    setItems(json.items || []);
    setRecommendations(json.recommendations || []);
    setLoaded(true);
  }

  useEffect(() => {
    load();
  }, []);

  async function sync() {
    setLoading(true);
    await fetch("/api/commitments", { method: "POST" });
    await load();
    setLoading(false);
  }

  const sp = items.find((r) => r.kind === "savings-plan");
  const ri = items.find((r) => r.kind === "reservation");
  const totalSavings = recommendations.reduce((a, r) => a + Number(r.estimated_monthly_savings), 0);

  return (
    <div className="space-y-6">
      <SetTitle title="Commitments" />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Commitment coverage &amp; recommendations</h1>
          <p className="text-sm text-muted-foreground">
            Savings Plans / Reserved Instance coverage, utilization, and purchase recommendations, sourced directly
            from AWS Cost Explorer.
          </p>
        </div>
        <Button onClick={sync} disabled={loading}>
          {loading ? "Syncing…" : "Sync from AWS"}
        </Button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard title="Savings Plans coverage" value={sp ? fmtPct(sp.coverage_pct) : "—"} sub="of eligible usage, last 30d" icon={ShieldCheck} />
        <MetricCard title="Savings Plans utilization" value={sp ? fmtPct(sp.utilized_pct) : "—"} sub="of purchased commitment" icon={Gauge} />
        <MetricCard
          title="Reserved Instance coverage"
          value={ri ? fmtPct(ri.coverage_pct) : "—"}
          sub="of eligible usage, last 30d"
          icon={ShieldCheck}
          iconClass="bg-violet-500/10 text-violet-600"
        />
        <MetricCard
          title="Reserved Instance utilization"
          value={ri ? fmtPct(ri.utilized_pct) : "—"}
          sub="of purchased commitment"
          icon={Gauge}
          iconClass="bg-violet-500/10 text-violet-600"
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm font-semibold">
            <PiggyBank className="h-4 w-4 text-emerald-600" /> Purchase recommendations
          </CardTitle>
          <CardDescription>
            {recommendations.length
              ? `${fmtCurrency(totalSavings)}/mo in additional savings available across ${recommendations.length} recommendation${recommendations.length > 1 ? "s" : ""}.`
              : "No recommendations yet — sync to check for uncovered on-demand usage."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!loaded ? null : recommendations.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {items.length
                ? "No additional commitment purchases are recommended right now — coverage looks efficient."
                : "No coverage rows yet. Connect live AWS credentials and sync."}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="py-2">Type</th>
                    <th>Service</th>
                    <th>Term</th>
                    <th className="text-right">Recommended commitment</th>
                    <th className="text-right">Est. monthly savings</th>
                    <th className="text-right">Savings %</th>
                    <th className="text-right">Upfront cost</th>
                  </tr>
                </thead>
                <tbody>
                  {recommendations.map((r) => (
                    <tr key={r.id} className="border-b">
                      <td className="py-2">
                        <Badge variant="secondary">{r.commitment_type === "savings-plan" ? "Savings Plan" : "Reserved Instance"}</Badge>
                      </td>
                      <td>{r.service}</td>
                      <td className="text-muted-foreground">
                        {r.term}, {r.payment_option}
                      </td>
                      <td className="text-right font-mono">
                        ${Number(r.recommended_hourly_commitment).toFixed(2)}/hr
                      </td>
                      <td className="text-right font-mono font-semibold text-emerald-600">{fmtCurrency(Number(r.estimated_monthly_savings))}</td>
                      <td className="text-right font-mono">{fmtPct(Number(r.estimated_savings_pct))}</td>
                      <td className="text-right font-mono">{fmtCurrency(Number(r.upfront_cost))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Coverage detail</CardTitle>
          <CardDescription>Raw sync rows, per account and commitment type.</CardDescription>
        </CardHeader>
        <CardContent>
          {items.length === 0 ? (
            <p className="text-sm text-muted-foreground">No coverage rows yet. Connect live AWS credentials and sync.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="py-2">Account</th>
                    <th>Kind</th>
                    <th className="text-right">Coverage %</th>
                    <th className="text-right">Utilization %</th>
                    <th className="text-right">On-demand $</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((r) => (
                    <tr key={r.id} className="border-b">
                      <td className="py-2">{r.account_id}</td>
                      <td>{r.kind}</td>
                      <td className="text-right font-mono">{fmtPct(Number(r.coverage_pct))}</td>
                      <td className="text-right font-mono">{fmtPct(Number(r.utilized_pct))}</td>
                      <td className="text-right font-mono">{fmtCurrency(Number(r.on_demand_cost))}</td>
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
