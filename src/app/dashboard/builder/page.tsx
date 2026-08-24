"use client";

import React, { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { LayoutDashboard, Plus, Trash2, MoveUp, MoveDown, SlidersHorizontal, Sparkles } from "lucide-react";
import { ThreeDimensionalBarChart } from "@/components/ui/3d-bars-chart";
import { fmtCurrency } from "@/lib/format";

interface Widget {
  id: string;
  title: string;
  type: "kpi" | "histogram" | "anomalies" | "simulator";
}

const WIDGETS_STORAGE_KEY = "es:builder-widgets";

const DEFAULT_WIDGETS: Widget[] = [
  { id: "w-1", title: "Monthly Spend KPI Overview", type: "kpi" },
  { id: "w-2", title: "Savings by Category (3D Histogram)", type: "histogram" },
  { id: "w-3", title: "Active Cost Anomalies", type: "anomalies" },
];

function loadWidgets(): Widget[] {
  try {
    const saved = localStorage.getItem(WIDGETS_STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved) as Widget[];
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {}
  return DEFAULT_WIDGETS;
}

export default function DashboardBuilderPage() {
  const [widgets, setWidgets] = useState<Widget[]>(DEFAULT_WIDGETS);
  const [hydrated, setHydrated] = useState(false);

  // Load persisted layout after mount (avoids SSR hydration mismatch).
  useEffect(() => {
    setWidgets(loadWidgets());
    setHydrated(true);
  }, []);

  // Persist on every change once hydrated.
  useEffect(() => {
    if (!hydrated) return;
    try {
      localStorage.setItem(WIDGETS_STORAGE_KEY, JSON.stringify(widgets));
    } catch {}
  }, [widgets, hydrated]);

  const [availableTypes] = useState<Array<{ type: Widget["type"]; title: string }>>([
    { type: "kpi", title: "Monthly Spend KPI Overview" },
    { type: "histogram", title: "Savings by Category (3D Histogram)" },
    { type: "anomalies", title: "Active Cost Anomalies" },
    { type: "simulator", title: "Right-Sizing Optimization Simulator" },
  ]);

  function addWidget(type: Widget["type"], title: string) {
    setWidgets((prev) => [...prev, { id: "w-" + Math.random().toString(36).slice(2, 8), title, type }]);
  }

  function removeWidget(id: string) {
    setWidgets((prev) => prev.filter((w) => w.id !== id));
  }

  function moveWidget(index: number, direction: "up" | "down") {
    const newIndex = direction === "up" ? index - 1 : index + 1;
    if (newIndex < 0 || newIndex >= widgets.length) return;
    const copy = [...widgets];
    const temp = copy[index];
    copy[index] = copy[newIndex];
    copy[newIndex] = temp;
    setWidgets(copy);
  }

  function resetLayout() {
    setWidgets(DEFAULT_WIDGETS);
  }

  const sampleHistogramData = [
    { name: "Right-size", value: 14200 },
    { name: "Stop Idle", value: 9800 },
    { name: "Delete EBS", value: 6400 },
    { name: "Savings Plan", value: 18500 },
  ];

  return (
    <div className="space-y-6 pb-12">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <LayoutDashboard className="h-6 w-6 text-primary" /> Custom Dashboard Builder
          </h1>
          <p className="text-sm text-muted-foreground">Arrange your personalized canvas of 3D histograms, KPIs, and FinOps modules.</p>
        </div>
        <div className="flex items-center gap-2">
          {availableTypes.map((at) => (
            <Button key={at.type} variant="outline" size="sm" onClick={() => addWidget(at.type, at.title)} className="gap-1.5">
              <Plus className="h-3.5 w-3.5" /> Add {at.title.split(" ")[0]}
            </Button>
          ))}
          <Button variant="ghost" size="sm" onClick={resetLayout} className="gap-1.5 text-muted-foreground">
            Reset layout
          </Button>
        </div>
      </div>

      <div className="space-y-4">
        {widgets.map((w, index) => (
          <Card key={w.id} className="relative group border shadow-md">
            <CardHeader className="flex flex-row items-center justify-between pb-2 bg-muted/30">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="h-4 w-4 text-muted-foreground" />
                <CardTitle className="text-base">{w.title}</CardTitle>
                <Badge variant="outline" className="text-[10px]">{w.type}</Badge>
              </div>
              <div className="flex items-center gap-1">
                <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => moveWidget(index, "up")} disabled={index === 0}>
                  <MoveUp className="h-3.5 w-3.5" />
                </Button>
                <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => moveWidget(index, "down")} disabled={index === widgets.length - 1}>
                  <MoveDown className="h-3.5 w-3.5" />
                </Button>
                <Button variant="ghost" size="icon" className="h-7 w-7 text-red-500 hover:text-red-600" onClick={() => removeWidget(w.id)}>
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            </CardHeader>
            <CardContent className="pt-4">
              {w.type === "kpi" && (
                <div className="grid gap-4 md:grid-cols-3">
                  <div className="rounded-lg border p-3">
                    <span className="text-xs text-muted-foreground">MTD Spend</span>
                    <p className="text-2xl font-bold font-mono">$184,500</p>
                  </div>
                  <div className="rounded-lg border p-3">
                    <span className="text-xs text-muted-foreground">Recoverable Waste</span>
                    <p className="text-2xl font-bold font-mono text-emerald-600">$28,900/mo</p>
                  </div>
                  <div className="rounded-lg border p-3">
                    <span className="text-xs text-muted-foreground">Tag Compliance</span>
                    <p className="text-2xl font-bold font-mono text-blue-600">78.3%</p>
                  </div>
                </div>
              )}
              {w.type === "histogram" && (
                <ThreeDimensionalBarChart data={sampleHistogramData} height={220} format={fmtCurrency} />
              )}
              {w.type === "anomalies" && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between rounded border p-3 text-sm">
                    <span>Database Cost Spike (ClickHouse us-east-1)</span>
                    <Badge variant="destructive">Critical ($4.2k)</Badge>
                  </div>
                  <div className="flex items-center justify-between rounded border p-3 text-sm">
                    <span>Traffic Surge on Search API</span>
                    <Badge variant="secondary">Warning ($1.8k)</Badge>
                  </div>
                </div>
              )}
              {w.type === "simulator" && (
                <div className="text-sm text-muted-foreground p-2">
                  Right-sizing simulator widget preview (aggressiveness 35%, projected savings $12,400/mo).
                </div>
              )}
            </CardContent>
          </Card>
        ))}
        {widgets.length === 0 && (
          <div className="py-16 text-center text-sm text-muted-foreground border-2 border-dashed rounded-xl">
            No widgets on your canvas. Click "Add" above to build your custom dashboard.
          </div>
        )}
      </div>
    </div>
  );
}
