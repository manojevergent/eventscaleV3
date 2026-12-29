"use client";

import React, { useMemo, useState } from "react";
import { Check, Copy, Info } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { fmtCurrency } from "@/lib/format";

interface IncrementalCostAnalysis {
  windowStart?: string;
  windowEnd?: string;
  windowHours?: number;
  hourlyBaselineUsd?: number;
  baselineIsManual?: boolean;
  hourly?: Array<{ hour: string; cost: number }>;
  costSource?: "ledger-measured" | "no-ledger" | "unmapped" | "fleet-estimated";
  totalCostUsd: number;
  baselineCostUsd?: number;
  baselineCoveredCostUsd?: number;
  unusedBaselineUsd?: number;
  incrementalCostUsd?: number;
  hourlyScaledUsd?: number;
}

function fmtHour(value: string): string {
  const raw = String(value || "").trim();
  if (!raw) return "—";
  const dt = new Date(raw.includes("T") ? raw : raw.replace(" ", "T") + "Z");
  if (Number.isNaN(dt.getTime())) return raw;
  return (
    dt.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) +
    " " +
    dt.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" }) +
    " UTC"
  );
}

function money(n: number): string {
  return fmtCurrency(n);
}

export function IncrementalCostInfoButton({
  analysis,
  eventLabel,
}: {
  analysis?: IncrementalCostAnalysis | null;
  eventLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const calc = useMemo(() => {
    if (!analysis) return null;
    const baseline = analysis.hourlyBaselineUsd ?? 0;
    const rows = (analysis.hourly || []).map((h) => {
      const actual = h.cost;
      const covered = Math.min(actual, baseline);
      const incremental = Math.max(0, actual - baseline);
      const unusedBaseline = Math.max(0, baseline - actual);
      return { hour: h.hour, actual, covered, incremental, unusedBaseline };
    });
    const baselineCoveredTotal = rows.reduce((s, r) => s + r.covered, 0);
    const incrementalTotal = rows.reduce((s, r) => s + r.incremental, 0);
    const actualTotal = rows.reduce((s, r) => s + r.actual, 0);
    const baselineCost = analysis.baselineCostUsd ?? baseline * (analysis.windowHours ?? 0);
    const baselineCovered = analysis.baselineCoveredCostUsd ?? baselineCoveredTotal;
    const incremental = analysis.incrementalCostUsd ?? incrementalTotal;
    const unusedBaseline = analysis.unusedBaselineUsd ?? Math.max(0, baselineCost - baselineCovered);
    const total = analysis.totalCostUsd ?? actualTotal;
    const netVsBaseline = total - baselineCost;
    return {
      baseline,
      rows,
      baselineCoveredTotal,
      incrementalTotal,
      actualTotal,
      baselineCost,
      baselineCovered,
      incremental,
      unusedBaseline,
      netVsBaseline,
    };
  }, [analysis]);

  function buildCopyText(): string {
    if (!analysis) return "";
    const lines: string[] = [];
    lines.push("Incremental event cost calculation");
    if (eventLabel) lines.push(`Event: ${eventLabel}`);
    lines.push(
      `Window (UTC): ${analysis.windowStart?.slice(0, 16).replace("T", " ")} -> ${analysis.windowEnd?.slice(0, 16).replace("T", " ")} (${analysis.windowHours ?? 0}h)`
    );
    lines.push(
      `Baseline: ${money(analysis.hourlyBaselineUsd ?? 0)}/hr (${analysis.baselineIsManual ? "manual daily override / 24" : "14-day median hourly cost before event"})`
    );
    lines.push("");

    if (analysis.costSource === "ledger-measured" && calc && calc.rows.length) {
      lines.push("Hourly breakdown:");
      for (const r of calc.rows) {
        lines.push(
          `${fmtHour(r.hour)}: actual ${money(r.actual)} = baseline-covered ${money(r.covered)} + incremental ${money(r.incremental)}${r.unusedBaseline > 0.01 ? ` (unused baseline ${money(r.unusedBaseline)})` : ""}`
        );
      }
      lines.push("");
      lines.push(`Baseline-covered = sum(min(actual hourly cost, ${money(calc.baseline)}/hr))`);
      lines.push(`= ${calc.rows.map((r) => money(r.covered)).join(" + ")}`);
      lines.push(`= ${money(calc.baselineCovered)}`);
      lines.push(`Incremental = sum(max(0, actual hourly cost - ${money(calc.baseline)}/hr))`);
      lines.push(`= ${calc.rows.map((r) => money(r.incremental)).join(" + ")}`);
      lines.push(`= ${money(calc.incremental)}`);
      lines.push("");
      lines.push(`Actual window total: ${money(analysis.totalCostUsd)}`);
      lines.push(`Potential baseline for window: ${money(calc.baselineCost)} (${money(calc.baseline)}/hr x ${analysis.windowHours ?? 0}h)`);
      lines.push(
        `Reconciliation: ${money(calc.baselineCovered)} baseline-covered + ${money(calc.incremental)} incremental = ${money(analysis.totalCostUsd)} window total`
      );
      if (calc.unusedBaseline > 0.01) {
        lines.push(
          `Unused baseline capacity: ${money(calc.baselineCost)} potential baseline - ${money(calc.baselineCovered)} baseline-covered = ${money(calc.unusedBaseline)}`
        );
      }
      lines.push(`Net difference vs potential baseline: ${calc.netVsBaseline >= 0 ? "+" : "-"}${money(Math.abs(calc.netVsBaseline))}`);
      lines.push(`Scaled capacity (peak hourly): ${money(analysis.hourlyScaledUsd ?? 0)}/hr`);
    } else if (analysis.costSource === "fleet-estimated") {
      lines.push("Estimated fleet window cost (billing ledger not yet ingested):");
      lines.push(`Hourly fleet rate: ${money(analysis.hourlyBaselineUsd ?? 0)}/hr`);
      lines.push(`Window cost = hourly rate x ${analysis.windowHours ?? 0}h = ${money(analysis.totalCostUsd)}`);
      lines.push("Incremental cost cannot be measured without billing ledger data.");
    } else {
      lines.push("No billing ledger coverage for this window yet; incremental cost is not estimated.");
    }
    return lines.join("\n");
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(buildCopyText());
      setCopied(true);
      toast.success("Calculation copied to clipboard");
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error("Clipboard unavailable");
    }
  }

  if (!analysis) {
    return <Info className="h-3 w-3 shrink-0 text-muted-foreground/60" aria-hidden="true" />;
  }

  const ledger = analysis.costSource === "ledger-measured";
  const baseline = calc?.baseline ?? 0;
  const rows = calc?.rows || [];

  return (
    <>
      <button
        type="button"
        title="View incremental cost calculation"
        aria-label="View incremental cost calculation"
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
        className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <Info className="h-3.5 w-3.5" />
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Info className="h-4 w-4 text-primary" /> How incremental event cost is calculated
            </DialogTitle>
            <DialogDescription>
              {eventLabel ? `Event ${eventLabel}. ` : ""}
              Measured from the hourly cost ledger for this event window.
            </DialogDescription>
          </DialogHeader>

          {ledger ? (
            <div className="space-y-4 text-sm">
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-lg border p-2.5">
                  <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Window</p>
                  <p className="mt-0.5 font-semibold">{analysis.windowHours ?? 0} hours</p>
                  <p className="text-[10px] text-muted-foreground">
                    {analysis.windowStart?.slice(0, 16).replace("T", " ")} → {analysis.windowEnd?.slice(0, 16).replace("T", " ")} UTC
                  </p>
                </div>
                <div className="rounded-lg border p-2.5">
                  <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Baseline hourly cost</p>
                  <p className="mt-0.5 font-semibold font-mono">{money(baseline)}/hr</p>
                  <p className="text-[10px] text-muted-foreground">
                    {analysis.baselineIsManual ? "manual daily baseline ÷ 24" : "median of hourly cost over 14 days before event"}
                  </p>
                </div>
                <div className="rounded-lg border p-2.5">
                  <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Baseline-covered cost</p>
                  <p className="mt-0.5 font-semibold font-mono">{money(calc?.baselineCovered ?? 0)}</p>
                  <p className="text-[10px] text-muted-foreground">Σ min(actual hourly cost, baseline)</p>
                </div>
                <div className="rounded-lg border p-2.5">
                  <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Incremental cost</p>
                  <p className="mt-0.5 font-semibold font-mono text-emerald-600">{money(analysis.incrementalCostUsd ?? 0)}</p>
                  <p className="text-[10px] text-muted-foreground">Σ max(0, actual − baseline)</p>
                </div>
              </div>

              <div className="rounded-lg border p-3">
                <p className="mb-1 text-xs font-semibold">Formula</p>
                <code className="block rounded bg-muted px-2.5 py-2 font-mono text-[11px] leading-relaxed">
                  actual hourly cost = min(actual, {money(baseline)}/hr) baseline-covered + max(0, actual − {money(baseline)}/hr) incremental
                </code>
                <p className="mt-2 text-xs text-muted-foreground">
                  Every hour&rsquo;s actual cost splits into the portion covered by the normal baseline rate and the spend above it. The potential baseline ({money(baseline)}/hr × {analysis.windowHours ?? 0}h = {money(calc?.baselineCost ?? analysis.baselineCostUsd ?? 0)}) is reduced by unused baseline capacity on cheaper hours, so <b>baseline-covered + incremental = actual window total</b>.
                </p>
              </div>

              {rows.length ? (
                <div className="overflow-x-auto rounded-lg border">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b bg-muted/50 text-left">
                        <th className="px-3 py-2 font-medium">Hour (UTC)</th>
                        <th className="px-3 py-2 text-right font-medium">Actual hourly cost</th>
                        <th className="px-3 py-2 text-right font-medium">Baseline-covered</th>
                        <th className="px-3 py-2 text-right font-medium">Incremental</th>
                        <th className="px-3 py-2 text-right font-medium">Unused baseline</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => (
                        <tr key={r.hour} className="border-b last:border-0">
                          <td className="px-3 py-2 font-mono">{fmtHour(r.hour)}</td>
                          <td className="px-3 py-2 text-right font-mono">{money(r.actual)}</td>
                          <td className="px-3 py-2 text-right font-mono text-muted-foreground">{money(r.covered)}</td>
                          <td className={`px-3 py-2 text-right font-mono font-semibold ${r.incremental > 0 ? "text-emerald-600" : "text-muted-foreground"}`}>
                            {money(r.incremental)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono text-muted-foreground">
                            {r.unusedBaseline > 0.01 ? money(r.unusedBaseline) : "—"}
                          </td>
                        </tr>
                      ))}
                      <tr className="bg-muted/40 font-semibold">
                        <td className="px-3 py-2">Total</td>
                        <td className="px-3 py-2 text-right font-mono">{money(analysis.totalCostUsd)}</td>
                        <td className="px-3 py-2 text-right font-mono text-muted-foreground">{money(calc?.baselineCovered ?? 0)}</td>
                        <td className="px-3 py-2 text-right font-mono text-emerald-600">{money(calc?.incremental ?? analysis.incrementalCostUsd ?? 0)}</td>
                        <td className="px-3 py-2 text-right font-mono text-muted-foreground">{money(calc?.unusedBaseline ?? 0)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              ) : null}

              <div className="flex flex-col gap-1.5 rounded-lg border bg-muted/30 px-3 py-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    Window total <b className="font-mono">{money(analysis.totalCostUsd)}</b> ={" "}
                    <b className="font-mono">{money(calc?.baselineCovered ?? 0)}</b> baseline-covered +{" "}
                    <b className="font-mono text-emerald-600">{money(calc?.incremental ?? analysis.incrementalCostUsd ?? 0)}</b> incremental
                  </span>
                  <Button size="sm" variant="outline" className="h-7 gap-1.5 text-xs" onClick={copy}>
                    {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                    {copied ? "Copied" : "Copy calculation"}
                  </Button>
                </div>
                {(calc?.unusedBaseline ?? 0) > 0.01 ? (
                  <span className="text-[11px] text-muted-foreground">
                    Potential baseline <b className="font-mono">{money(calc?.baselineCost ?? analysis.baselineCostUsd ?? 0)}</b> −{" "}
                    <b className="font-mono">{money(calc?.baselineCovered ?? 0)}</b> baseline-covered ={" "}
                    <b className="font-mono">{money(calc?.unusedBaseline ?? 0)}</b> unused baseline capacity (not charged)
                  </span>
                ) : null}
              </div>
            </div>
          ) : analysis.costSource === "fleet-estimated" ? (
            <div className="space-y-3 text-sm">
              <p className="text-muted-foreground">
                Billing data is not yet ingested for this period, so this shows the estimated fleet running cost, not an incremental amount above baseline.
              </p>
              <code className="block rounded bg-muted px-3 py-2 font-mono text-xs">
                fleet hourly rate {money(analysis.hourlyBaselineUsd ?? 0)}/hr × {analysis.windowHours ?? 0}h = {money(analysis.totalCostUsd)}
              </code>
              <Button size="sm" variant="outline" className="gap-1.5" onClick={copy}>
                <Copy className="h-3.5 w-3.5" /> Copy calculation
              </Button>
            </div>
          ) : (
            <div className="space-y-3 text-sm">
              <p className="text-muted-foreground">
                No billing ledger rows cover this event window yet. Incremental cost will be calculated once Cost Explorer ledger data is available for these hours.
              </p>
              <Button size="sm" variant="outline" className="gap-1.5" onClick={copy}>
                <Copy className="h-3.5 w-3.5" /> Copy calculation
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
