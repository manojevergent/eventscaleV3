"use client";

import React, { useMemo } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { fmtCurrency } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface CalendarViewEvent {
  id: string;
  summary: string;
  customer: string;
  startsAt: string;
  endsAt: string;
  expectedTraffic: number;
  status: string;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function addDays(d: Date, days: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

export function PlannedEventsCalendarView({
  events,
  analysisMap,
  mode,
  onModeChange,
  viewDate,
  onViewDateChange,
  onEventClick,
}: {
  events: CalendarViewEvent[];
  analysisMap: Record<string, { totalCostUsd: number } | undefined>;
  mode: "month" | "week";
  onModeChange: (mode: "month" | "week") => void;
  viewDate: Date;
  onViewDateChange: (d: Date) => void;
  onEventClick: (ev: CalendarViewEvent) => void;
}) {
  const maxCost = useMemo(
    () => Math.max(1, ...events.map((e) => analysisMap[e.id]?.totalCostUsd ?? 0)),
    [events, analysisMap]
  );

  const cells = useMemo(() => {
    if (mode === "month") {
      const year = viewDate.getFullYear();
      const month = viewDate.getMonth();
      const first = new Date(year, month, 1);
      const start = addDays(first, -first.getDay());
      return Array.from({ length: 42 }, (_, i) => addDays(start, i));
    }
    const base = startOfDay(viewDate);
    const weekStart = addDays(base, -base.getDay());
    return Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  }, [mode, viewDate]);

  const eventsByDay = useMemo(() => {
    const map = new Map<string, CalendarViewEvent[]>();
    for (const e of events) {
      const d = new Date(e.startsAt);
      if (Number.isNaN(d.getTime())) continue;
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      const list = map.get(key) || [];
      list.push(e);
      map.set(key, list);
    }
    for (const list of map.values()) list.sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());
    return map;
  }, [events]);

  const today = new Date();
  const monthLabel = mode === "month"
    ? `${MONTHS[viewDate.getMonth()]} ${viewDate.getFullYear()}`
    : `${MONTHS[cells[0].getMonth()].slice(0, 3)} ${cells[0].getDate()} – ${MONTHS[cells[6].getMonth()].slice(0, 3)} ${cells[6].getDate()}, ${cells[6].getFullYear()}`;

  function shift(delta: number) {
    if (mode === "month") onViewDateChange(new Date(viewDate.getFullYear(), viewDate.getMonth() + delta, 1));
    else onViewDateChange(addDays(viewDate, delta * 7));
  }

  function heatClass(cost: number): string {
    if (cost <= 0) return "border-border bg-background";
    const ratio = Math.min(1, cost / maxCost);
    if (ratio >= 0.7) return "border-red-500/50 bg-red-500/15";
    if (ratio >= 0.35) return "border-amber-500/50 bg-amber-500/15";
    return "border-emerald-500/50 bg-emerald-500/10";
  }

  return (
    <div className="p-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Button variant="outline" size="sm" className="h-7 px-2" onClick={() => shift(-1)} aria-label="Previous">
            <ChevronLeft className="h-3.5 w-3.5" />
          </Button>
          <Button variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={() => onViewDateChange(new Date())}>
            Today
          </Button>
          <Button variant="outline" size="sm" className="h-7 px-2" onClick={() => shift(1)} aria-label="Next">
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
          <span className="ml-1 text-sm font-semibold">{monthLabel}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <div className="flex items-center gap-1 text-[10px] text-muted-foreground">
            <span className="inline-block h-2 w-2 rounded-sm bg-emerald-500/40" /> low
            <span className="inline-block h-2 w-2 rounded-sm bg-amber-500/40" /> medium
            <span className="inline-block h-2 w-2 rounded-sm bg-red-500/40" /> high incremental cost
          </div>
          <div className="flex rounded border border-input p-0.5">
            {(["month", "week"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => onModeChange(m)}
                className={cn(
                  "rounded px-2 py-0.5 text-[11px] capitalize",
                  mode === m ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"
                )}
              >
                {m}
              </button>
            ))}
          </div>
        </div>
      </div>

      {mode === "month" ? (
        <>
          <div className="grid grid-cols-7 text-center text-[10px] font-medium text-muted-foreground">
            {WEEKDAYS.map((w) => <div key={w} className="py-1">{w}</div>)}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {cells.map((cell) => {
              const key = `${cell.getFullYear()}-${cell.getMonth()}-${cell.getDate()}`;
              const dayEvents = eventsByDay.get(key) || [];
              const inMonth = cell.getMonth() === viewDate.getMonth();
              return (
                <div
                  key={key}
                  className={cn(
                    "min-h-[92px] rounded-md border p-1",
                    !inMonth && "bg-muted/30 opacity-70",
                    sameDay(cell, today) && "border-primary ring-1 ring-primary/30"
                  )}
                >
                  <div className="mb-0.5 flex items-center justify-between text-[10px]">
                    <span className={cn("font-medium", sameDay(cell, today) && "text-primary")}>{cell.getDate()}</span>
                    {dayEvents.length > 0 && <span className="text-[9px] text-muted-foreground">{dayEvents.length}</span>}
                  </div>
                  <div className="space-y-0.5">
                    {dayEvents.slice(0, 3).map((e) => {
                      const cost = analysisMap[e.id]?.totalCostUsd ?? 0;
                      return (
                        <button
                          key={e.id}
                          type="button"
                          onClick={() => onEventClick(e)}
                          title={`${e.customer} · ${e.summary} · ${fmtCurrency(cost)}`}
                          className={cn("block w-full truncate rounded border px-1 py-0.5 text-left text-[9px] leading-tight", heatClass(cost))}
                        >
                          <span className="font-semibold">{e.customer}</span>
                          {cost > 0 ? ` · ${fmtCurrency(cost)}` : ""}
                        </button>
                      );
                    })}
                    {dayEvents.length > 3 && (
                      <button
                        type="button"
                        onClick={() => {
                          onViewDateChange(cell);
                          onModeChange("week");
                        }}
                        className="text-[9px] text-primary hover:underline"
                      >
                        +{dayEvents.length - 3} more
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <div className="grid grid-cols-7 gap-1">
          {cells.map((cell) => {
            const key = `${cell.getFullYear()}-${cell.getMonth()}-${cell.getDate()}`;
            const dayEvents = eventsByDay.get(key) || [];
            return (
              <div
                key={key}
                className={cn(
                  "min-h-[360px] rounded-md border p-1",
                  sameDay(cell, today) && "border-primary ring-1 ring-primary/30"
                )}
              >
                <div className="mb-1 flex items-center justify-between text-[10px]">
                  <span className={cn("font-semibold", sameDay(cell, today) && "text-primary")}>
                    {WEEKDAYS[cell.getDay()]} {cell.getDate()}
                  </span>
                  {dayEvents.length > 0 && <Badge variant="outline" className="px-1 py-0 text-[9px]">{dayEvents.length}</Badge>}
                </div>
                <div className="space-y-1">
                  {dayEvents.map((e) => {
                    const cost = analysisMap[e.id]?.totalCostUsd ?? 0;
                    const d = new Date(e.startsAt);
                    return (
                      <button
                        key={e.id}
                        type="button"
                        onClick={() => onEventClick(e)}
                        className={cn("block w-full rounded border p-1 text-left text-[10px] leading-tight", heatClass(cost))}
                        title={e.summary}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="font-semibold truncate">{e.customer}</span>
                          <span className="shrink-0 font-mono text-[9px]">{fmtCurrency(cost)}</span>
                        </div>
                        <div className="text-[9px] text-muted-foreground">
                          {d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}
                        </div>
                        <div className="mt-0.5 line-clamp-2 text-[9px] text-muted-foreground">{e.summary}</div>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
