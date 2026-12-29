"use client";

import React, { useEffect, useState } from "react";
import { Activity, ChevronDown, ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { fmtCompact, fmtNumber, fmtPct } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { EventTrafficSplit } from "@/lib/traffic-split";

function fmtWindow(value: string): string {
  if (!value) return "-";
  return value.slice(0, 16).replace("T", " ") + " UTC";
}

export function TrafficSplitPanel({
  split,
  loading,
  error,
  highlightCustomer,
  className,
}: {
  split: EventTrafficSplit | null;
  loading?: boolean;
  error?: string | null;
  highlightCustomer?: string;
  className?: string;
}) {
  const highlighted = (highlightCustomer || "").trim().toLowerCase();
  const [endpointsOpen, setEndpointsOpen] = useState(false);

  useEffect(() => {
    setEndpointsOpen(false);
  }, [split]);

  return (
    <div className={cn("space-y-3 rounded-lg border bg-background p-3", className)}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5 text-xs font-semibold">
            <Activity className="h-3.5 w-3.5 text-primary" /> API traffic split
          </div>
          <p className="mt-0.5 text-[10px] text-muted-foreground">
            {highlightCustomer
              ? `Total requests for ${highlightCustomer} in this event window.`
              : "Total requests by customer for the event window."}{" "}
            READ = endpoint starts with <code className="rounded bg-muted px-1 font-mono">get</code>; WRITE = all other endpoints.
          </p>
        </div>
        {split && split.hasData ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="outline" className="text-[10px]">
              {split.source === "newrelic-live" ? "New Relic live" : "New Relic hourly ledger"}
            </Badge>
            <span className="text-[10px] font-mono text-muted-foreground">
              {fmtWindow(split.windowStart)} {" -> "} {fmtWindow(split.windowEnd)}
              {split.windowHours ? ` (${split.windowHours}h)` : ""}
            </span>
          </div>
        ) : null}
      </div>

      {loading ? (
        <div className="space-y-2 animate-pulse">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-14 rounded-md border bg-muted/40" />
            ))}
          </div>
          <div className="h-20 rounded-md border bg-muted/30" />
        </div>
      ) : error ? (
        <div className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-600">
          Failed to load API traffic split: {error}
        </div>
      ) : !split || !split.hasData ? (
        <div className="rounded-md border border-dashed px-3 py-3 text-xs text-muted-foreground">
          No New Relic request rows cover this event window yet.
          {split?.windowStart ? (
            <span className="ml-1 font-mono text-[10px]">
              ({fmtWindow(split.windowStart)} {" -> "} {fmtWindow(split.windowEnd)})
            </span>
          ) : null}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-md border bg-card px-2.5 py-2">
              <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Total requests</div>
              <div className="font-mono text-sm font-semibold" title={fmtNumber(split.totalRequests)}>
                {fmtCompact(split.totalRequests)}
              </div>
              <div className="text-[10px] text-muted-foreground">{split.customers} customer{split.customers === 1 ? "" : "s"}</div>
            </div>
            <div className="rounded-md border border-sky-500/30 bg-sky-500/5 px-2.5 py-2">
              <div className="text-[10px] uppercase tracking-wide text-sky-700 dark:text-sky-400">Read (get*)</div>
              <div className="font-mono text-sm font-semibold text-sky-600" title={fmtNumber(split.readRequests)}>
                {fmtCompact(split.readRequests)}
              </div>
              <div className="text-[10px] text-muted-foreground">{fmtPct(split.readPct)} of requests</div>
            </div>
            <div className="rounded-md border border-amber-500/30 bg-amber-500/5 px-2.5 py-2">
              <div className="text-[10px] uppercase tracking-wide text-amber-700 dark:text-amber-400">Write (non-get)</div>
              <div className="font-mono text-sm font-semibold text-amber-600" title={fmtNumber(split.writeRequests)}>
                {fmtCompact(split.writeRequests)}
              </div>
              <div className="text-[10px] text-muted-foreground">{fmtPct(split.writePct)} of requests</div>
            </div>
            <div className="rounded-md border bg-card px-2.5 py-2">
              <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Endpoints</div>
              <div className="font-mono text-sm font-semibold">{split.endpoints}</div>
              <div className="text-[10px] text-muted-foreground">categorized</div>
            </div>
          </div>

          <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
            <div className="bg-sky-500" style={{ width: `${Math.max(0, Math.min(100, split.readPct))}%` }} title={`READ ${fmtPct(split.readPct)}`} />
            <div className="bg-amber-500" style={{ width: `${Math.max(0, Math.min(100, split.writePct))}%` }} title={`WRITE ${fmtPct(split.writePct)}`} />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
              <span>{highlightCustomer ? `Requests for ${highlightCustomer}` : "Requests by customer"}</span>
              <span>{split.customerRows.length} customer{split.customerRows.length === 1 ? "" : "s"}</span>
            </div>
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b bg-muted/50 text-left text-[10px] uppercase tracking-wide text-muted-foreground">
                    <th className="px-2.5 py-1.5 font-medium">Customer</th>
                    <th className="px-2.5 py-1.5 text-right font-medium">Read</th>
                    <th className="px-2.5 py-1.5 text-right font-medium">Write</th>
                    <th className="px-2.5 py-1.5 text-right font-medium">Total</th>
                    <th className="px-2.5 py-1.5 font-medium">Read / Write split</th>
                  </tr>
                </thead>
                <tbody>
                  {split.customerRows.map((c) => {
                    const isEventCustomer = highlighted && c.customer.toLowerCase() === highlighted;
                    return (
                      <tr
                        key={c.customer}
                        className={cn("border-b last:border-0", isEventCustomer && "bg-primary/5")}
                      >
                        <td className="px-2.5 py-1.5 font-medium">
                          <span className="inline-flex items-center gap-1.5">
                            {c.customer}
                            {isEventCustomer ? <Badge variant="outline" className="px-1 py-0 text-[9px]">event customer</Badge> : null}
                          </span>
                        </td>
                        <td className="px-2.5 py-1.5 text-right font-mono text-sky-600" title={fmtNumber(c.readRequests)}>
                          {fmtCompact(c.readRequests)}
                          <span className="ml-1 text-[10px] text-muted-foreground">{fmtPct(c.readPct)}</span>
                        </td>
                        <td className="px-2.5 py-1.5 text-right font-mono text-amber-600" title={fmtNumber(c.writeRequests)}>
                          {fmtCompact(c.writeRequests)}
                          <span className="ml-1 text-[10px] text-muted-foreground">{fmtPct(c.writePct)}</span>
                        </td>
                        <td className="px-2.5 py-1.5 text-right font-mono font-semibold" title={fmtNumber(c.totalRequests)}>
                          {fmtCompact(c.totalRequests)}
                        </td>
                        <td className="px-2.5 py-1.5">
                          <div className="flex items-center gap-2">
                            <div className="flex h-1.5 w-20 overflow-hidden rounded-full bg-muted">
                              <div className="bg-sky-500" style={{ width: `${Math.max(0, Math.min(100, c.readPct))}%` }} />
                              <div className="bg-amber-500" style={{ width: `${Math.max(0, Math.min(100, c.writePct))}%` }} />
                            </div>
                            <span className="whitespace-nowrap text-[10px] font-normal text-muted-foreground">
                              {fmtPct(c.readPct)} read / {fmtPct(c.writePct)} write
                            </span>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {split.customerRows.length > 1 ? (
                    <tr className="bg-muted/40 font-semibold">
                      <td className="px-2.5 py-1.5">Total</td>
                      <td className="px-2.5 py-1.5 text-right font-mono text-sky-600" title={fmtNumber(split.readRequests)}>
                        {fmtCompact(split.readRequests)}
                      </td>
                      <td className="px-2.5 py-1.5 text-right font-mono text-amber-600" title={fmtNumber(split.writeRequests)}>
                        {fmtCompact(split.writeRequests)}
                      </td>
                      <td className="px-2.5 py-1.5 text-right font-mono" title={fmtNumber(split.totalRequests)}>
                        {fmtCompact(split.totalRequests)}
                      </td>
                      <td className="px-2.5 py-1.5 text-[10px] font-normal text-muted-foreground">
                        {fmtPct(split.readPct)} read / {fmtPct(split.writePct)} write
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </div>

          <div className="space-y-1">
            <button
              type="button"
              onClick={() => setEndpointsOpen((open) => !open)}
              aria-expanded={endpointsOpen}
              className="flex w-full cursor-pointer items-center justify-between rounded-md border bg-muted/30 px-2.5 py-1.5 text-left text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted/60"
            >
              <span className="inline-flex items-center gap-1.5 text-foreground">
                {endpointsOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                Endpoints ({split.endpointRows.length})
              </span>
              <span>{endpointsOpen ? "Click to collapse" : "Click to expand"} · sorted by total requests</span>
            </button>
            {endpointsOpen ? (
              <div className="max-h-60 overflow-auto rounded-md border">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 z-10 bg-muted/90 backdrop-blur">
                    <tr className="border-b text-left text-[10px] uppercase tracking-wide text-muted-foreground">
                      <th className="px-2.5 py-1.5 font-medium">Customer</th>
                      <th className="px-2.5 py-1.5 font-medium">Endpoint</th>
                      <th className="px-2.5 py-1.5 font-medium">Type</th>
                      <th className="px-2.5 py-1.5 text-right font-medium">Requests</th>
                      <th className="px-2.5 py-1.5 text-right font-medium">Share</th>
                    </tr>
                  </thead>
                  <tbody>
                    {split.endpointRows.map((r, i) => (
                      <tr key={`${r.customer}|${r.endpoint}|${i}`} className="border-b last:border-0">
                        <td className="px-2.5 py-1.5 text-muted-foreground">{r.customer}</td>
                        <td className="px-2.5 py-1.5 font-mono">{r.endpoint}</td>
                        <td className="px-2.5 py-1.5">
                          <Badge
                            variant="outline"
                            className={cn(
                              "px-1.5 py-0 text-[9px] font-semibold",
                              r.operation === "read"
                                ? "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-400"
                                : "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400"
                            )}
                          >
                            {r.operation === "read" ? "READ" : "WRITE"}
                          </Badge>
                        </td>
                        <td className="px-2.5 py-1.5 text-right font-mono" title={fmtNumber(r.requests)}>
                          {fmtCompact(r.requests)}
                        </td>
                        <td className="px-2.5 py-1.5 text-right font-mono text-muted-foreground">{fmtPct(r.sharePct)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
