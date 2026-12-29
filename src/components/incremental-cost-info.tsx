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
      const diff = actual - baseline;
      const counted = Math.max(0, diff);
      return { hour: h.hour, actual, diff, counted };
    });
    const incrementalTotal = rows.reduce((s, r) => s + r.counted, 0);
    const actualTotal = rows.reduce((s, r) => s + r.actual, 0);
    const baselineCost = analysis.baselineCostUsd ?? baseline * (analysis.windowHours ?? 0);
    const incremental = analysis.incrementalCostUsd ?? incrementalTotal;
    const belowBaseline = Math.max(0, baselineCost + incremental - (analysis.totalCostUsd ?? actualTotal));
    const netVsBaseline = (analysis.totalCostUsd ?? actualTotal) - baselineCost;
    return { baseline, rows, incrementalTotal, actualTotal, baselineCost, incremental, belowBaseline, netVsBaseline };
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
        const op = r.diff >= 0 ? "-" : "+";
        lines.push(
          `${fmtHour(r.hour)}: actual ${money(r.actual)} ${op} baseline ${money(calc.baseline)} = ${money(Math.abs(r.diff))} ${r.diff >= 0 ? "above" : "below"} baseline -> counted ${money(r.counted)}`
        );
      }
      lines.push("");
      lines.push(`Incremental = sum(max(0, actual hourly cost - ${money(calc.baseline)}/hr))`);
      lines.push(`= ${calc.rows.map((r) => money(r.counted)).join(" + ")}`);
      lines.push(`= ${money(calc.incrementalTotal)}`);
      lines.push("");
      lines.push(`Actual window total: ${money(analysis.totalCostUsd)}`);
      lines.push(`Baseline for window: ${money(calc.baselineCost)} (${money(calc.baseline)}/hr x ${analysis.windowHours ?? 0}h)`);
      lines.push(`Incremental cost (positive hours above baseline): ${money(calc.incremental)}`);
      if (calc.belowBaseline > 0.01) {
        lines.push(`Below-baseline offset (not credited): -${money(calc.belowBaseline)}`);
      }
      lines.push(
        `Reconciliation: ${money(calc.baselineCost)} baseline + ${money(calc.incremental)} incremental${calc.belowBaseline > 0.01 ? ` - ${money(calc.belowBaseline)} below baseline` : ""} = ${money(analysis.totalCostUsd)} window total`
      );
      lines.push(`Net difference vs baseline: ${calc.netVsBaseline >= 0 ? "+" : "-"}${money(Math.abs(calc.netVsBaseline))}`);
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
              <div className="grid gap-2 sm:grid-cols-3">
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
                  <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Incremental cost</p>
                  <p className="mt-0.5 font-semibold font-mono text-emerald-600">{money(analysis.incrementalCostUsd ?? 0)}</p>
                  <p className="text-[10px] text-muted-foreground">positive hours above baseline only</p>
                </div>
              </div>

              <div className="rounded-lg border p-3">
                <p className="mb-1 text-xs font-semibold">Formula</p>
                <code className="block rounded bg-muted px-2.5 py-2 font-mono text-[11px] leading-relaxed">
                  incremental = Σ max(0, actual hourly cost − {money(baseline)}/hr) over {analysis.windowHours ?? 0}h
                </code>
                <p className="mt-2 text-xs text-muted-foreground">
                  For each hour, subtract the normal baseline hourly rate from that hour&rsquo;s actual cost. Hours below baseline are not counted as negative credits; the below-baseline portion is shown separately in the window reconciliation below so the numbers add up to the actual ledger total.
                </p>
              </div>

              {rows.length ? (
                <div className="overflow-x-auto rounded-lg border">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b bg-muted/50 text-left">
                        <th className="px-3 py-2 font-medium">Hour (UTC)</th>
                        <th className="px-3 py-2 text-right font-medium">Actual hourly cost</th>
                        <th className="px-3 py-2 text-right font-medium">Baseline</th>
                        <th className="px-3 py-2 text-right font-medium">Actual − baseline</th>
                        <th className="px-3 py-2 text-right font-medium">Counted increment</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => (
                        <tr key={r.hour} className="border-b last:border-0">
                          <td className="px-3 py-2 font-mono">{fmtHour(r.hour)}</td>
                          <td className="px-3 py-2 text-right font-mono">{money(r.actual)}</td>
                          <td className="px-3 py-2 text-right font-mono text-muted-foreground">{money(baseline)}</td>
                          <td className={`px-3 py-2 text-right font-mono ${r.diff >= 0 ? "text-emerald-600" : "text-muted-foreground"}`}>
                            {r.diff >= 0 ? "+" : "−"}{money(Math.abs(r.diff))}
                            {r.diff < 0 ? <span className="ml-1 text-[10px] text-muted-foreground">(below baseline)</span> : null}
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-semibold">{money(r.counted)}</td>
                        </tr>
                      ))}
                      <tr className="bg-muted/40 font-semibold">
                        <td className="px-3 py-2">Total</td>
                        <td className="px-3 py-2 text-right font-mono">{money(analysis.totalCostUsd)}</td>
                        <td className="px-3 py-2 text-right font-mono text-muted-foreground">
                          {money(baseline)} × {analysis.windowHours ?? 0}h = {money(calc?.baselineCost ?? analysis.baselineCostUsd ?? 0)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono">
                          {(calc?.netVsBaseline ?? 0) >= 0 ? "+" : "−"}{money(Math.abs(calc?.netVsBaseline ?? 0))}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-emerald-600">{money(calc?.incremental ?? analysis.incrementalCostUsd ?? 0)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-xs">
                <span>
                  Window total <b className="font-mono">{money(analysis.totalCostUsd)}</b> ={" "}
                  <b className="font-mono">{money(calc?.baselineCost ?? analysis.baselineCostUsd ?? 0)}</b> baseline +{" "}
                  <b className="font-mono text-emerald-600">{money(calc?.incremental ?? analysis.incrementalCostUsd ?? 0)}</b> incremental
                  {(calc?.belowBaseline ?? 0) > 0.01 ? (
                    <>
                      {" "}− <b className="font-mono">{money(calc?.belowBaseline ?? 0)}</b> below baseline
                    </>
                  ) : null}
                </span>
                <Button size="sm" variant="outline" className="h-7 gap-1.5 text-xs" onClick={copy}>
                  {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied ? "Copied" : "Copy calculation"}
                </Button>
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
