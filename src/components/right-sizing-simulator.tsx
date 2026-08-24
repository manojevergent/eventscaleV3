"use client";

import React, { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { fmtCurrency } from "@/lib/format";
import { Sliders, Zap, CheckCircle2, ShieldAlert } from "lucide-react";

export function RightSizingSimulator() {
  const [aggressiveness, setAggressiveness] = useState(35); // 10% to 80%

  const baseMonthlySpend = 148000;
  const savingsPct = Math.round(aggressiveness * 0.45);
  const monthlySavings = Math.round((baseMonthlySpend * savingsPct) / 100);
  const optimizedSpend = baseMonthlySpend - monthlySavings;
  const headroomPct = Math.max(10, 45 - Math.round(aggressiveness * 0.3));

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Sliders className="h-5 w-5 text-primary" /> Right-Sizing Optimization Simulator
        </CardTitle>
        <CardDescription>Drag the aggressiveness slider to preview projected savings vs performance headroom.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="space-y-3">
          <div className="flex items-center justify-between text-sm">
            <span className="font-medium">Optimization Aggressiveness: <span className="font-bold text-primary">{aggressiveness}%</span></span>
            <span className="text-xs text-muted-foreground">{aggressiveness < 25 ? "Conservative" : aggressiveness < 55 ? "Balanced" : "Aggressive"}</span>
          </div>
          <input
            type="range"
            min="10"
            max="80"
            value={aggressiveness}
            onChange={(e) => setAggressiveness(Number(e.target.value))}
            className="w-full h-2 bg-muted rounded-lg appearance-none cursor-pointer accent-primary"
          />
        </div>

        <div className="grid gap-4 md:grid-cols-3">
          <div className="rounded-lg border p-3 bg-card space-y-1">
            <span className="text-xs text-muted-foreground">Original Monthly Spend</span>
            <p className="text-xl font-bold font-mono">{fmtCurrency(baseMonthlySpend)}</p>
          </div>
          <div className="rounded-lg border p-3 bg-emerald-500/10 border-emerald-500/30 space-y-1">
            <span className="text-xs text-emerald-600 font-semibold">Projected Monthly Savings</span>
            <p className="text-xl font-bold font-mono text-emerald-600">{fmtCurrency(monthlySavings)}/mo</p>
          </div>
          <div className="rounded-lg border p-3 bg-card space-y-1">
            <span className="text-xs text-muted-foreground">Remaining Headroom</span>
            <p className={`text-xl font-bold font-mono ${headroomPct < 20 ? "text-amber-500" : "text-primary"}`}>{headroomPct}% buffer</p>
          </div>
        </div>

        {headroomPct < 20 && (
          <div className="flex items-center gap-2 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-400">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>Warning: Aggressiveness above 55% reduces headroom below 20%. Ensure peak traffic spikes are accounted for.</span>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
