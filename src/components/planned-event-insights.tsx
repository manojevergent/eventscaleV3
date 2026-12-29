"use client";

import React from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, ClipboardCopy, Download, RefreshCw, Sparkles, Target, TrendingUp, Wallet, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fmtCurrency } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface EventInsightData {
  analysis: {
    totalCostUsd: number;
    actualCostUsd?: number;
    baselineCostUsd?: number;
    dailyAvgUsd?: number;
    windowHours?: number;
    windowStart?: string;
    windowEnd?: string;
    coveragePct?: number;
    hoursWithData?: number;
    wasScaled?: boolean;
    manualBaselineDailyUsd?: number | null;
    manualBaselineApplied?: boolean;
  };
  coverage: { coveragePct: number; hoursWithData: number; windowHours: number };
  warnings: {
    overlaps: Array<{ id: string; summary: string; startsAt: string; endsAt: string }>;
    duplicateOf?: string;
    isDuplicate: boolean;
  };
  approval: {
    eventId: string;
    status: "draft" | "pending" | "approved" | "rejected";
    estimatedCost: number;
    approvedCost: number;
    requestedBy: string;
    approvedBy: string;
    note: string;
    updatedAt: string;
  } | null;
  forecast: {
    estimatedIncrementalCost: number;
    low: number;
    high: number;
    confidence: number;
    method: string;
    basisCount: number;
    similarEvents: Array<{
      eventId: string;
      summary: string;
      startsAt: string;
      expectedTraffic: number;
      durationHours: number;
      incrementalCost: number;
      actualCost: number;
      similarity: number;
    }>;
  };
  budget: {
    budgetId: string;
    budgetName: string;
    budgetAmount: number;
    currentForecast: number;
    eventForecast: number;
    projectedSpend: number;
    utilizationPct: number;
    status: "on-track" | "at-risk" | "over";
    message: string;
  } | null;
  capacity: {
    expectedTraffic: number;
    observedPeak: number;
    recommendedPeakCapacity: number;
    targetCapacity: number;
    headroomPct: number;
    trafficDeltaPct: number;
    advice: string[];
    plannerHref: string;
  };
  chargeback: { enabled: boolean; rate: number; amount: number };
  commitments: { coveragePct: number; onDemandExposurePct: number; note: string };
  anomalyExplanation: string[];
  idleWaste: {
    windowStart: string;
    windowEnd: string;
    tailIncrementalCost: number;
    hasData: boolean;
    message: string;
  } | null;
  debrief: { headline: string; summary: string[]; recommendation: string };
  fleet: { avgUtilization: number; avgHeadroom: number; atRisk: number; projectedPeak: number } | null;
}

export function PlannedEventInsightsPanel({
  eventId,
  insight,
  loading,
  baselineDraft,
  onBaselineDraft,
  onSaveBaseline,
  savingBaseline,
  onApproval,
  approvalSaving,
  onRecalculate,
  onCopyDebrief,
  onDownloadDebrief,
}: {
  eventId?: string;
  insight: EventInsightData | null;
  loading: boolean;
  baselineDraft: string;
  onBaselineDraft: (v: string) => void;
  onSaveBaseline: () => void;
  savingBaseline: boolean;
  onApproval: (status: "pending" | "approved" | "rejected", note: string) => void;
  approvalSaving: boolean;
  onRecalculate: () => void;
  onCopyDebrief: () => void;
  onDownloadDebrief: () => void;
}) {
  const [note, setNote] = React.useState("");
  const [open, setOpen] = React.useState(false);

  React.useEffect(() => {
    setOpen(false);
  }, [eventId]);

  if (!loading && !insight) return null;

  const header = (
    <button
      type="button"
      onClick={() => setOpen((value) => !value)}
      aria-expanded={open}
      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold transition-colors hover:bg-muted/40"
    >
      <span className="inline-flex items-center gap-1.5">
        {open ? <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" /> : <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />}
        <Sparkles className="h-3.5 w-3.5 text-violet-500" /> Event Intelligence
        {loading && !insight ? <span className="text-[10px] font-normal text-muted-foreground animate-pulse">loading…</span> : null}
      </span>
      <span className="text-[10px] font-normal text-muted-foreground">
        {open ? "Click to collapse" : "Click to expand · forecast, guardrails, approval & debrief"}
      </span>
    </button>
  );

  if (!insight) {
    return (
      <div className="rounded-lg border bg-background">
        {header}
        {open ? (
          <div className="border-t px-3 py-2 text-xs text-muted-foreground animate-pulse">
            Loading forecast, guardrails, approval and debrief…
          </div>
        ) : null}
      </div>
    );
  }

  const { forecast, budget, capacity, coverage, warnings, approval, chargeback, commitments, idleWaste } = insight;
  const approvalStatus = approval?.status || "none";

  return (
    <div className="rounded-lg border bg-background">
      {header}
      {open ? (
        <div className="space-y-3 border-t p-3">
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <Button variant="outline" size="sm" className="h-7 gap-1 px-2 text-[11px]" onClick={onRecalculate}>
              <RefreshCw className="h-3 w-3" /> Recalculate
            </Button>
            <Link href="/dashboard/event-cost" className="rounded border border-input px-2 py-1 text-[11px] hover:bg-muted">
              Cost Explorer / drilldown →
            </Link>
            <Link href="/dashboard/assets-mapping" className="rounded border border-input px-2 py-1 text-[11px] hover:bg-muted">
              Assets mapping →
            </Link>
            <Link href="/dashboard/alerts" className="rounded border border-input px-2 py-1 text-[11px] hover:bg-muted">
              Event cost alerts →
            </Link>
          </div>

          <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-md border bg-card p-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
            <TrendingUp className="h-3.5 w-3.5 text-primary" /> Cost forecast
          </div>
          <p className="mt-1 font-mono text-lg font-bold text-foreground">{fmtCurrency(forecast.estimatedIncrementalCost)}</p>
          <p className="text-[10px] text-muted-foreground">
            Range {fmtCurrency(forecast.low)} – {fmtCurrency(forecast.high)} · confidence {forecast.confidence}%
          </p>
          <p className="mt-1 text-[10px] text-muted-foreground">{forecast.method} · {forecast.basisCount} similar</p>
          <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-muted">
            <div className="h-full bg-primary" style={{ width: `${Math.max(0, Math.min(100, forecast.confidence))}%` }} />
          </div>
          {forecast.similarEvents.length > 0 && (
            <div className="mt-2 space-y-0.5 border-t pt-1">
              <p className="text-[9px] uppercase tracking-wide text-muted-foreground">Similar past events</p>
              {forecast.similarEvents.slice(0, 3).map((s) => (
                <div key={s.eventId} className="flex items-center justify-between gap-1 text-[10px]">
                  <span className="truncate text-muted-foreground" title={s.summary}>{s.summary}</span>
                  <span className="shrink-0 font-mono">{fmtCurrency(s.incrementalCost)} · {s.similarity}%</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-md border bg-card p-2">
          <div className="flex items-center justify-between gap-1 text-[11px] font-semibold text-muted-foreground">
            <span>Data coverage & warnings</span>
            <Badge variant={coverage.coveragePct >= 75 ? "outline" : "destructive"} className="px-1 py-0 text-[9px]">
              {coverage.coveragePct}% covered
            </Badge>
          </div>
          <p className="mt-1 text-[10px] text-muted-foreground">
            {coverage.hoursWithData} of ~{Math.max(1, Math.ceil(coverage.windowHours))} hourly buckets have cost rows
            ({coverage.windowHours.toFixed(1)}h window incl. buffers).
          </p>
          {coverage.coveragePct < 75 && (
            <p className="mt-1 flex items-center gap-1 text-[10px] text-amber-600">
              <AlertTriangle className="h-3 w-3" /> Partial ledger coverage — cost may be incomplete.
            </p>
          )}
          {warnings.isDuplicate && (
            <p className="mt-1 flex items-center gap-1 text-[10px] text-red-500">
              <AlertTriangle className="h-3 w-3" /> Possible duplicate event in the same window.
            </p>
          )}
          {warnings.overlaps.length > 0 && (
            <p className="mt-1 text-[10px] text-amber-600">
              Overlaps {warnings.overlaps.length} other event(s) for this customer.
            </p>
          )}
          <div className="mt-2 border-t pt-1 text-[10px] text-muted-foreground">
            <p>
              Chargeback: {chargeback.enabled ? `${fmtCurrency(chargeback.amount)} @ ${chargeback.rate}x` : "disabled"}
            </p>
            <p className="mt-0.5">Commitment coverage: {commitments.coveragePct}% · on-demand exposure {commitments.onDemandExposurePct}%</p>
            <p className="mt-0.5">{commitments.note}</p>
          </div>
        </div>

        <div className="rounded-md border bg-card p-2">
          <div className="flex items-center justify-between gap-1 text-[11px] font-semibold text-muted-foreground">
            <span className="flex items-center gap-1"><Wallet className="h-3.5 w-3.5 text-primary" /> Budget guardrail</span>
            {budget && (
              <Badge
                variant={budget.status === "over" ? "destructive" : budget.status === "at-risk" ? "default" : "outline"}
                className="px-1 py-0 text-[9px] capitalize"
              >
                {budget.status}
              </Badge>
            )}
          </div>
          {budget ? (
            <>
              <p className="mt-1 text-xs font-medium">{budget.budgetName}</p>
              <p className="mt-0.5 text-[10px] text-muted-foreground">
                {fmtCurrency(budget.projectedSpend)} / {fmtCurrency(budget.budgetAmount)} ({budget.utilizationPct}%)
              </p>
              <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className={cn("h-full", budget.status === "over" ? "bg-red-500" : budget.status === "at-risk" ? "bg-amber-500" : "bg-emerald-500")}
                  style={{ width: `${Math.min(100, budget.utilizationPct)}%` }}
                />
              </div>
              <p className="mt-1 text-[10px] text-muted-foreground">{budget.message}</p>
            </>
          ) : (
            <p className="mt-1 text-[10px] text-muted-foreground">No budgets configured yet.</p>
          )}
        </div>

        <div className="rounded-md border bg-card p-2">
          <div className="flex items-center gap-1 text-[11px] font-semibold text-muted-foreground">
            <Target className="h-3.5 w-3.5 text-primary" /> Capacity recommendation
          </div>
          <p className="mt-1 text-xs font-medium">
            Peak target: {capacity.recommendedPeakCapacity.toLocaleString()} users
          </p>
          <p className="text-[10px] text-muted-foreground">
            Provision ~{capacity.targetCapacity.toLocaleString()} capacity for {capacity.headroomPct}% headroom · observed peak {capacity.observedPeak.toLocaleString()}
          </p>
          <ul className="mt-1 space-y-0.5 pl-3 text-[10px] text-muted-foreground list-disc">
            {capacity.advice.slice(0, 3).map((a, i) => <li key={i}>{a}</li>)}
          </ul>
          <Link href={capacity.plannerHref} className="mt-1 inline-block text-[10px] text-primary hover:underline">
            Open Event Planner →
          </Link>
        </div>
      </div>

      <div className="grid gap-2 md:grid-cols-2">
        <div className="rounded-md border bg-card p-2">
          <p className="text-[11px] font-semibold text-muted-foreground">Why this cost?</p>
          <ul className="mt-1 space-y-0.5 pl-3 text-[10px] text-muted-foreground list-disc">
            {insight.anomalyExplanation.map((line, i) => <li key={i}>{line}</li>)}
          </ul>
          {idleWaste && (
            <p className={cn("mt-1 rounded border px-2 py-1 text-[10px]", idleWaste.tailIncrementalCost > 0.5 ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>
              {idleWaste.message}
            </p>
          )}
        </div>

        <div className="rounded-md border bg-card p-2 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-semibold text-muted-foreground">Event approval</p>
            <Badge variant={approvalStatus === "approved" ? "default" : approvalStatus === "rejected" ? "destructive" : "outline"} className="px-1 py-0 text-[9px] capitalize">
              {approval?.status || "not requested"}
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Approval note…"
              className="h-6 flex-1 min-w-[100px] text-[10px]"
            />
            <Button size="sm" variant="outline" className="h-6 gap-1 px-2 text-[10px]" disabled={approvalSaving} onClick={() => onApproval("pending", note)}>
              Request
            </Button>
            <Button size="sm" variant="outline" className="h-6 gap-1 px-2 text-[10px] text-emerald-600" disabled={approvalSaving} onClick={() => onApproval("approved", note)}>
              <CheckCircle2 className="h-3 w-3" /> Approve
            </Button>
            <Button size="sm" variant="outline" className="h-6 gap-1 px-2 text-[10px] text-red-500" disabled={approvalSaving} onClick={() => onApproval("rejected", note)}>
              <XCircle className="h-3 w-3" /> Reject
            </Button>
          </div>
          {approval && (
            <p className="text-[9px] text-muted-foreground">
              Est. {fmtCurrency(approval.estimatedCost)} · approved {fmtCurrency(approval.approvedCost)}
              {approval.requestedBy ? ` · requested by ${approval.requestedBy}` : ""}
              {approval.approvedBy ? ` · decided by ${approval.approvedBy}` : ""}
              {approval.note ? ` · "${approval.note}"` : ""}
            </p>
          )}
        </div>
      </div>

      <div className="rounded-md border bg-card p-2">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[11px] font-semibold text-muted-foreground">Post-event debrief</p>
          <div className="flex items-center gap-1.5">
            <Button variant="outline" size="sm" className="h-6 gap-1 px-2 text-[10px]" onClick={onCopyDebrief}>
              <ClipboardCopy className="h-3 w-3" /> Copy
            </Button>
            <Button variant="outline" size="sm" className="h-6 gap-1 px-2 text-[10px]" onClick={onDownloadDebrief}>
              <Download className="h-3 w-3" /> Download
            </Button>
          </div>
        </div>
        <p className="mt-1 text-xs font-medium">{insight.debrief.headline}</p>
        <ul className="mt-1 space-y-0.5 pl-3 text-[10px] text-muted-foreground list-disc">
          {insight.debrief.summary.map((line, i) => <li key={i}>{line}</li>)}
        </ul>
        <p className="mt-1 text-[10px] font-medium text-foreground">Recommendation: {insight.debrief.recommendation}</p>
      </div>
        </div>
      ) : null}
    </div>
  );
}
