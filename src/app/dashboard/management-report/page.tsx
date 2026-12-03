"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Download, FileSpreadsheet, RefreshCw, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { SetTitle } from "@/components/set-title";
import { LoadingChart } from "@/components/charts";
import { cn } from "@/lib/utils";

interface ReportRow {
  kind: "customer" | "no-event" | "optimization" | "total";
  customer: string;
  region: string;
  regionLabel: string;
  values: number[];
  total: number;
  note?: string;
}

interface ManagementReport {
  year: number;
  months: Array<{ key: string; label: string }>;
  rows: ReportRow[];
  totals: {
    ledgerTotal: number;
    rowSum: number;
    delta: number;
    customerTotal: number;
    noEventTotal: number;
    optimizationTotal: number;
  };
  generatedAt: string;
}

const KIND_LABEL: Record<ReportRow["kind"], string> = {
  customer: "Customer",
  "no-event": "No Event",
  optimization: "Optimization",
  total: "Total",
};

export default function ManagementReportPage() {
  const currentYear = new Date().getFullYear();
  const [year, setYear] = useState(currentYear);
  const [data, setData] = useState<ManagementReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState<"detailed" | "summary" | false>(false);

  const load = useCallback(async (y: number) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/reports/management?year=${y}`);
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Failed to build report");
      setData(json);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to load report");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(year);
  }, [load, year]);

  const exportCsv = useCallback(async (mode: "detailed" | "summary") => {
    setExporting(mode);
    try {
      const format = mode === "summary" ? "csv-summary" : "csv";
      const res = await fetch(`/api/reports/management?year=${year}&format=${format}`);
      if (!res.ok) throw new Error("Export failed");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = mode === "summary"
        ? `management-cost-report-${year}-summary.csv`
        : `management-cost-report-${year}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast.success(mode === "summary" ? "Summary exported" : "Exported to CSV", {
        description: mode === "summary"
          ? "One row per customer — regions consolidated."
          : "Full detail — one row per customer × region.",
      });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Export failed");
    } finally {
      setExporting(false);
    }
  }, [year]);

  // Grouped row sections for rendering
  const sections = useMemo(() => {
    if (!data) return [];
    const customers = data.rows.filter((r) => r.kind === "customer");
    const noEvents = data.rows.filter((r) => r.kind === "no-event");
    const optimizations = data.rows.filter((r) => r.kind === "optimization");
    const total = data.rows.find((r) => r.kind === "total");
    return [
      { key: "customer" as const, label: "Customers", rows: customers, tone: "text-foreground" },
      { key: "no-event" as const, label: "No Event (unattributed platform cost)", rows: noEvents, tone: "text-foreground" },
      { key: "optimization" as const, label: "Optimization (identified savings)", rows: optimizations, tone: "text-emerald-700" },
    ].filter((s) => s.rows.length > 0 || s.key === "customer");
  }, [data]);

  const fmtCell = (v: number): string => (v ? Math.round(v).toLocaleString("en-US") : "-");

  return (
    <div className="space-y-5">
      <SetTitle title="Management Cost Report" />

      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Management Cost Report</h1>
          <p className="text-sm text-muted-foreground">
            Executive matrix — cost per customer per region per month, with unattributed (No Event) and identified
            optimization savings. Reconciles 100% with the AWS Cost Explorer ledger.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={year}
            onChange={(e) => setYear(Number(e.target.value))}
            className="h-9 cursor-pointer rounded-md border border-input bg-background px-3 text-sm font-medium outline-none"
          >
            {[currentYear, currentYear - 1, currentYear - 2].map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
          <Button variant="outline" size="sm" onClick={() => load(year)} disabled={loading} className="h-9 gap-1.5">
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} /> Refresh
          </Button>
          <Button size="sm" onClick={() => exportCsv("summary")} disabled={!!exporting || !data} className="h-9 gap-1.5" variant="outline">
            {exporting === "summary" ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <FileSpreadsheet className="h-3.5 w-3.5" />}
            Summary CSV
          </Button>
          <Button size="sm" onClick={() => exportCsv("detailed")} disabled={!!exporting || !data} className="h-9 gap-1.5 font-semibold">
            {exporting === "detailed" ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            Detailed CSV
          </Button>
        </div>
      </div>

      {/* Accuracy banner */}
      {data ? (
        <div
          className={cn(
            "flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-xs",
            Math.abs(data.totals.delta) < 0.01
              ? "border-emerald-500/40 bg-emerald-500/5 text-emerald-700"
              : "border-amber-500/40 bg-amber-500/5 text-amber-700"
          )}
        >
          <ShieldCheck className="h-4 w-4 shrink-0" />
          <span className="font-semibold">Accuracy check:</span>
          <span className="font-mono">
            Ledger {data.totals.ledgerTotal.toLocaleString("en-US", { maximumFractionDigits: 2 })} USD = row sum{" "}
            {data.totals.rowSum.toLocaleString("en-US", { maximumFractionDigits: 2 })} USD · delta{" "}
            {data.totals.delta.toFixed(2)}
          </span>
          {Math.abs(data.totals.delta) < 0.01 ? (
            <Badge variant="secondary" className="text-[10px] font-semibold text-emerald-700">reconciled ✓</Badge>
          ) : (
            <Badge variant="destructive" className="text-[10px] font-semibold">mismatch</Badge>
          )}
          <span className="text-muted-foreground">
            · Customers {data.totals.customerTotal.toLocaleString("en-US", { maximumFractionDigits: 0 })} · No Event{" "}
            {data.totals.noEventTotal.toLocaleString("en-US", { maximumFractionDigits: 0 })} · Optimization savings{" "}
            {data.totals.optimizationTotal.toLocaleString("en-US", { maximumFractionDigits: 0 })}
          </span>
        </div>
      ) : null}

      {/* Pivot table */}
      <Card>
        <CardHeader className="p-4 pb-2">
          <CardTitle className="flex items-center gap-2 text-sm font-semibold">
            <FileSpreadsheet className="h-4 w-4 text-primary" />
            Cost by Customer × Region × Month — {data?.year || year}
          </CardTitle>
          <CardDescription className="text-[11px]">
            Values are USD rounded to whole dollars; “-” means no spend that month. Optimization rows are identified
            savings (informational, not deducted from the ledger total).
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {loading && !data ? (
            <LoadingChart height={320} label="Building management report from the cost ledger…" />
          ) : !data ? (
            <p className="py-12 text-center text-sm text-muted-foreground">No report data.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b-2 bg-muted/40 text-left text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                    <th className="sticky left-0 z-10 bg-muted/40 px-3 py-2.5 backdrop-blur">Customer</th>
                    <th className="px-3 py-2.5">Region</th>
                    {data.months.map((m) => (
                      <th key={m.key} className="px-3 py-2.5 text-right whitespace-nowrap">
                        {m.label}
                      </th>
                    ))}
                    <th className="border-l px-3 py-2.5 text-right whitespace-nowrap">Total {data.year}</th>
                    <th className="px-3 py-2.5">Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {sections.map((section) => (
                    <React.Fragment key={section.key}>
                      {section.rows.length > 0 ? (
                        <tr key={`sec-${section.key}`} className="bg-muted/20">
                          <td
                            colSpan={4 + data.months.length}
                            className="sticky left-0 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground backdrop-blur"
                          >
                            {section.label}
                          </td>
                          <td className="border-l" />
                          <td />
                        </tr>
                      ) : null}
                      {section.rows.map((r, ri) => (
                        <tr
                          key={`${section.key}-${ri}`}
                          className={cn(
                            "border-b transition-colors hover:bg-primary/5",
                            r.kind === "optimization" && "bg-emerald-500/[0.04]"
                          )}
                        >
                          <td
                            className={cn(
                              "sticky left-0 z-10 whitespace-nowrap bg-card px-3 py-1.5 font-semibold text-foreground backdrop-blur",
                              r.kind === "optimization" && "bg-[#f4faf6]"
                            )}
                          >
                            {r.customer}
                          </td>
                          <td className="whitespace-nowrap px-3 py-1.5 text-muted-foreground">{r.regionLabel || r.region}</td>
                          {r.values.map((v, mi) => (
                            <td
                              key={mi}
                              className={cn(
                                "whitespace-nowrap px-3 py-1.5 text-right font-mono",
                                v ? "text-foreground" : "text-muted-foreground/40"
                              )}
                            >
                              {fmtCell(v)}
                            </td>
                          ))}
                          <td className="whitespace-nowrap border-l bg-muted/10 px-3 py-1.5 text-right font-mono font-bold text-foreground">
                            {fmtCell(r.total)}
                          </td>
                          <td className="max-w-[180px] px-3 py-1.5 text-[10px] text-muted-foreground">{r.note || ""}</td>
                        </tr>
                      ))}
                    </React.Fragment>
                  ))}
                </tbody>
                <tfoot>
                  {data.rows
                    .filter((r) => r.kind === "total")
                    .map((r) => (
                      <tr key="total" className="border-t-2 bg-primary/5 font-bold">
                        <td className="sticky left-0 z-10 bg-background px-3 py-2.5 text-sm font-bold text-foreground backdrop-blur">
                          Total
                        </td>
                        <td />
                        {r.values.map((v, mi) => (
                          <td key={mi} className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-sm text-foreground">
                            {fmtCell(v)}
                          </td>
                        ))}
                        <td className="whitespace-nowrap border-l bg-muted/20 px-3 py-2.5 text-right font-mono text-sm text-foreground">
                          {fmtCell(r.total)}
                        </td>
                        <td />
                      </tr>
                    ))}
                </tfoot>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
