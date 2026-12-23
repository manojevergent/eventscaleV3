"use client";

import React, { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Gauge, TrendingUp, Calendar, Zap, AlertTriangle, ArrowUpRight, ArrowDownRight, RefreshCw } from "lucide-react";
import { fmtCurrency, fmtCurrencyCompact } from "@/lib/format";
import { AwsServiceIcon, AwsServiceLabel } from "@/components/aws-service-icon";
import { CostConstellation } from "@/components/cost-constellation";
import { RightSizingSimulator } from "@/components/right-sizing-simulator";

interface VelocityItem {
  service: string;
  currentSpend7d: number;
  previousSpend7d: number;
  velocityPct: number;
  momentumScore: number;
  status: "accelerating" | "stable" | "decelerating";
}

interface SeasonalityItem {
  dayOfWeek: string;
  avgCost: number;
  variancePct: number;
}

interface BurnoutItem {
  budgetName: string;
  budgetAmount: number;
  currentSpendMtd: number;
  dailyBurnRate: number;
  daysRemainingToExhaustion: number | null;
  projectedMonthEndSpend: number;
  status: "safe" | "warning" | "breach-imminent";
}

interface RightSizingItem {
  resourceId: string;
  name: string;
  service: string;
  region: string;
  currentInstanceType: string;
  recommendedInstanceType: string;
  avgUtilizationPct: number;
  monthlySavingsUsd: number;
  reason: string;
}

export default function FinOpsAnalyticsPage() {
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<{
    velocity: VelocityItem[];
    seasonality: SeasonalityItem[];
    burnout: BurnoutItem[];
    rightSizing: RightSizingItem[];
  } | null>(null);

  async function loadData() {
    setLoading(true);
    try {
      const res = await fetch("/api/finops/analytics");
      const json = await res.json();
      if (json.ok) setData(json);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadData();
  }, []);

  return (
    <div className="space-y-6 pb-12">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">FinOps Analytics & Trending</h1>
          <p className="text-sm text-muted-foreground">Cost velocity momentum, seasonality decomposition, burnout forecasting, and right-sizing advisor.</p>
        </div>
        <Button variant="outline" size="sm" onClick={loadData} disabled={loading} className="gap-2">
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> Refresh
        </Button>
      </div>

      {/* Burnout & Exhaustion Forecasts */}
      <div className="grid gap-4 md:grid-cols-3">
        {(data?.burnout || []).map((b, i) => (
          <Card key={i} className={b.status === "breach-imminent" ? "border-red-500/50 bg-red-500/5" : b.status === "warning" ? "border-amber-500/50 bg-amber-500/5" : ""}>
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between">
                <CardTitle className="text-base font-semibold">{b.budgetName}</CardTitle>
                <Badge variant={b.status === "breach-imminent" ? "destructive" : b.status === "warning" ? "secondary" : "outline"}>
                  {b.status.replace("-", " ")}
                </Badge>
              </div>
              <CardDescription>Budget: {fmtCurrency(b.budgetAmount)}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">MTD Spend:</span>
                <span className="font-medium">{fmtCurrency(b.currentSpendMtd)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Projected End:</span>
                <span className={`font-semibold ${b.projectedMonthEndSpend > b.budgetAmount ? "text-red-500" : "text-emerald-500"}`}>
                  {fmtCurrency(b.projectedMonthEndSpend)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Days to Exhaustion:</span>
                <span className="font-mono font-bold">{b.daysRemainingToExhaustion != null ? `${b.daysRemainingToExhaustion} days` : "Safe (>30d)"}</span>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Cost Velocity & Momentum */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <TrendingUp className="h-5 w-5 text-primary" /> Cost Velocity & Momentum Scoring
          </CardTitle>
          <CardDescription>Tracking spend acceleration (second derivative) week-over-week across services.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="pb-2 font-medium">Service</th>
                  <th className="pb-2 text-right font-medium">Current 7d</th>
                  <th className="pb-2 text-right font-medium">Previous 7d</th>
                  <th className="pb-2 text-right font-medium">Velocity (WoW)</th>
                  <th className="pb-2 text-right font-medium">Momentum Score</th>
                  <th className="pb-2 text-right font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {(data?.velocity || []).map((v, i) => (
                  <tr key={i} className="border-b last:border-0 hover:bg-muted/40">
                    <td className="py-3 font-medium">
                      <AwsServiceLabel service={v.service} iconSize={16} />
                    </td>
                    <td className="py-3 text-right">{fmtCurrency(v.currentSpend7d)}</td>
                    <td className="py-3 text-right text-muted-foreground">{fmtCurrency(v.previousSpend7d)}</td>
                    <td className={`py-3 text-right font-semibold flex items-center justify-end gap-1 ${v.velocityPct > 0 ? "text-red-500" : "text-emerald-500"}`}>
                      {v.velocityPct > 0 ? <ArrowUpRight className="h-4 w-4" /> : <ArrowDownRight className="h-4 w-4" />}
                      {v.velocityPct > 0 ? `+${v.velocityPct}%` : `${v.velocityPct}%`}
                    </td>
                    <td className="py-3 text-right font-mono font-bold">{v.momentumScore}</td>
                    <td className="py-3 text-right">
                      <Badge variant={v.status === "accelerating" ? "destructive" : v.status === "decelerating" ? "secondary" : "outline"}>
                        {v.status}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-6 md:grid-cols-2">
        {/* Right-Sizing Advisor */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Zap className="h-5 w-5 text-amber-500" /> Right-Sizing Advisor
            </CardTitle>
            <CardDescription>Underutilized instances recommended for down-sizing.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {(data?.rightSizing || []).map((r, i) => (
              <div key={i} className="flex items-start justify-between rounded-lg border p-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold">{r.name}</span>
                    <Badge variant="outline" className="gap-1">
                      <AwsServiceIcon service={r.service} size={13} />
                      {r.service}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">{r.currentInstanceType} → <span className="font-medium text-emerald-600">{r.recommendedInstanceType}</span> ({r.region})</p>
                  <p className="text-xs text-muted-foreground">{r.reason}</p>
                </div>
                <div className="text-right">
                  <span className="font-bold text-emerald-600">save {fmtCurrency(r.monthlySavingsUsd)}/mo</span>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>

        {/* Seasonality Decomposition */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Calendar className="h-5 w-5 text-blue-500" /> Seasonality & Day-of-Week Variance
            </CardTitle>
            <CardDescription>Cyclical spend variance compared to 30-day average baseline.</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {(data?.seasonality || []).map((s, i) => (
                <div key={i} className="flex items-center justify-between text-sm">
                  <span className="font-medium w-28">{s.dayOfWeek}</span>
                  <div className="flex-1 mx-4">
                    <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                      <div className={`h-full ${s.variancePct >= 0 ? "bg-blue-500" : "bg-emerald-500"}`} style={{ width: `${Math.min(100, Math.abs(s.variancePct) * 3 + 40)}%` }} />
                    </div>
                  </div>
                  <span className="w-24 text-right font-mono">{fmtCurrency(s.avgCost)}/day</span>
                  <span className={`w-16 text-right font-mono text-xs ${s.variancePct >= 0 ? "text-red-500" : "text-emerald-500"}`}>
                    {s.variancePct >= 0 ? `+${s.variancePct}%` : `${s.variancePct}%`}
                  </span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        <CostConstellation />
        <RightSizingSimulator />
      </div>
    </div>
  );
}
