"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { CalendarRange, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

type TzMode = "local" | "utc";
type Field = "from" | "to";

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

const TIME_SLOTS = Array.from({ length: 96 }, (_, i) => {
  const h = Math.floor(i / 4);
  const m = (i % 4) * 15;
  return { h, m, label: `${pad2(h)}:${pad2(m)}` };
});

function pad2(n: number): string {
  return String(Math.max(0, Math.trunc(n))).padStart(2, "0");
}

function tzOffsetLabel(mode: TzMode): string {
  if (mode === "utc") return "UTC+00:00";
  const off = -new Date().getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const abs = Math.abs(off);
  return `UTC${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

function parts(d: Date, tz: TzMode) {
  if (tz === "utc") {
    return {
      y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(),
      h: d.getUTCHours(), mi: d.getUTCMinutes(), dow: d.getUTCDay(),
    };
  }
  return {
    y: d.getFullYear(), mo: d.getMonth(), d: d.getDate(),
    h: d.getHours(), mi: d.getMinutes(), dow: d.getDay(),
  };
}

function makeDate(y: number, mo: number, d: number, h: number, mi: number, tz: TzMode): Date {
  return tz === "utc" ? new Date(Date.UTC(y, mo, d, h, mi, 0, 0)) : new Date(y, mo, d, h, mi, 0, 0);
}

function startOfDay(d: Date, tz: TzMode): Date {
  const p = parts(d, tz);
  return makeDate(p.y, p.mo, p.d, 0, 0, tz);
}

function endOfDay(d: Date, tz: TzMode): Date {
  const p = parts(d, tz);
  return makeDate(p.y, p.mo, p.d, 23, 59, tz);
}

function addDays(d: Date, days: number, tz: TzMode): Date {
  const p = parts(d, tz);
  return makeDate(p.y, p.mo, p.d + days, p.h, p.mi, tz);
}

function dayKey(y: number, mo: number, d: number): string {
  return `${y}-${mo}-${d}`;
}

function formatField(d: Date, tz: TzMode): string {
  const p = parts(d, tz);
  return `${pad2(p.d)}-${pad2(p.mo + 1)}-${p.y} ${pad2(p.h)}:${pad2(p.mi)}`;
}

function formatRangeLabel(from: Date, to: Date, tz: TzMode): string {
  const a = parts(from, tz);
  const b = parts(to, tz);
  const left = `${pad2(a.d)} ${MONTHS[a.mo].slice(0, 3)} ${pad2(a.h)}:${pad2(a.mi)}`;
  const right = `${pad2(b.d)} ${MONTHS[b.mo].slice(0, 3)} ${pad2(b.h)}:${pad2(b.mi)}`;
  return `${left} – ${right}`;
}

function buildMonthGrid(y: number, mo: number, tz: TzMode) {
  const firstDow = parts(makeDate(y, mo, 1, 0, 0, tz), tz).dow;
  const cells: Array<{ date: Date; y: number; mo: number; d: number; inMonth: boolean }> = [];
  for (let i = 0; i < 42; i++) {
    const date = makeDate(y, mo, 1 - firstDow + i, 0, 0, tz);
    const p = parts(date, tz);
    cells.push({ date, y: p.y, mo: p.mo, d: p.d, inMonth: p.mo === mo && p.y === y });
  }
  return cells;
}

interface Preset {
  id: string;
  label: string;
  getRange: (now: Date, tz: TzMode) => { from: Date; to: Date };
}

const PRESETS: Preset[] = [
  { id: "1h", label: "Last 1 Hour", getRange: (now) => ({ from: new Date(now.getTime() - 3600000), to: now }) },
  { id: "24h", label: "Last 24 Hours", getRange: (now) => ({ from: new Date(now.getTime() - 86400000), to: now }) },
  { id: "7d", label: "Last 7 Days", getRange: (now) => ({ from: new Date(now.getTime() - 7 * 86400000), to: now }) },
  { id: "30d", label: "Last 30 Days", getRange: (now) => ({ from: new Date(now.getTime() - 30 * 86400000), to: now }) },
  { id: "90d", label: "Last 90 Days", getRange: (now) => ({ from: new Date(now.getTime() - 90 * 86400000), to: now }) },
  { id: "180d", label: "Last 180 Days", getRange: (now) => ({ from: new Date(now.getTime() - 180 * 86400000), to: now }) },
  {
    id: "today",
    label: "Today",
    getRange: (now, tz) => ({ from: startOfDay(now, tz), to: now }),
  },
  {
    id: "yesterday",
    label: "Yesterday",
    getRange: (now, tz) => {
      const y = addDays(now, -1, tz);
      return { from: startOfDay(y, tz), to: endOfDay(y, tz) };
    },
  },
];

export interface DateTimeRangePickerProps {
  from: Date | null;
  to: Date | null;
  onChange: (from: Date | null, to: Date | null) => void;
  defaultLabel?: string;
  className?: string;
}

export function DateTimeRangePicker({
  from,
  to,
  onChange,
  defaultLabel = "Last 180 Days",
  className,
}: DateTimeRangePickerProps) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"presets" | "custom">("presets");
  const [tz, setTz] = useState<TzMode>("local");
  const [label, setLabel] = useState(defaultLabel);
  const [draftFrom, setDraftFrom] = useState<Date>(() => from ?? new Date(Date.now() - 180 * 86400000));
  const [draftTo, setDraftTo] = useState<Date>(() => to ?? new Date());
  const [activeField, setActiveField] = useState<Field | null>("from");
  const [viewMonth, setViewMonth] = useState<{ y: number; mo: number }>(() => {
    const p = parts(from ?? new Date(Date.now() - 180 * 86400000), "local");
    return { y: p.y, mo: p.mo };
  });
  const rootRef = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const localLabel = mounted ? tzOffsetLabel("local") : "UTC+00:00";
  const tzOptions = useMemo(
    () =>
      localLabel === "UTC+00:00"
        ? [{ value: "local" as TzMode, label: "UTC+00:00" }]
        : [
            { value: "local" as TzMode, label: localLabel },
            { value: "utc" as TzMode, label: "UTC+00:00" },
          ],
    [localLabel]
  );

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function openPicker() {
    const now = new Date();
    const initFrom = from ?? new Date(now.getTime() - 180 * 86400000);
    const initTo = to ?? now;
    setDraftFrom(initFrom);
    setDraftTo(initTo);
    const p = parts(initFrom, tz);
    setViewMonth({ y: p.y, mo: p.mo });
    setActiveField("from");
    setView("presets");
    setOpen(true);
  }

  function selectField(field: Field) {
    setActiveField(field);
    const target = field === "from" ? draftFrom : draftTo;
    const p = parts(target, tz);
    setViewMonth({ y: p.y, mo: p.mo });
  }

  function applyPreset(preset: Preset) {
    const { from: f, to: t } = preset.getRange(new Date(), tz);
    setDraftFrom(f);
    setDraftTo(t);
    setLabel(preset.label);
    onChange(f, t);
    setOpen(false);
  }

  function applyCustom() {
    if (draftTo.getTime() < draftFrom.getTime()) return;
    setLabel(formatRangeLabel(draftFrom, draftTo, tz));
    onChange(draftFrom, draftTo);
    setOpen(false);
  }

  function clearRange() {
    setLabel(defaultLabel);
    onChange(null, null);
    setOpen(false);
  }

  function selectDate(cell: { y: number; mo: number; d: number }) {
    if (!activeField) return;
    const current = activeField === "from" ? draftFrom : draftTo;
    const cp = parts(current, tz);
    const next = makeDate(cell.y, cell.mo, cell.d, cp.h, cp.mi, tz);
    if (activeField === "from") setDraftFrom(next);
    else setDraftTo(next);
    setViewMonth({ y: cell.y, mo: cell.mo });
  }

  function selectTime(slot: { h: number; m: number }) {
    if (!activeField) return;
    const current = activeField === "from" ? draftFrom : draftTo;
    const cp = parts(current, tz);
    const next = makeDate(cp.y, cp.mo, cp.d, slot.h, slot.m, tz);
    if (activeField === "from") setDraftFrom(next);
    else setDraftTo(next);
  }

  const rangeInvalid = draftTo.getTime() < draftFrom.getTime();

  return (
    <div ref={rootRef} className={cn("relative inline-block", className)}>
      <button
        type="button"
        onClick={() => (open ? setOpen(false) : openPicker())}
        className={cn(
          "flex h-7 items-center gap-1.5 rounded border bg-background px-2 text-xs transition-colors",
          open ? "border-primary ring-1 ring-primary/30" : "border-input hover:bg-muted/40"
        )}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <CalendarRange className="h-3.5 w-3.5 shrink-0 text-primary" />
        <span className="max-w-[230px] truncate font-medium">{label}</span>
        <span className="text-muted-foreground">|</span>
        <span className="whitespace-nowrap text-[10px] text-muted-foreground">
          {mounted ? tzOffsetLabel(tz) : "UTC+00:00"}
        </span>
        <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
      </button>

      {open && (
        <div className="absolute left-0 top-full z-[60] mt-1 w-[342px] max-w-[calc(100vw-2rem)] rounded-md border bg-popover p-3 text-popover-foreground shadow-xl">
          <div className="flex items-center justify-between gap-2 border-b pb-2">
            {view === "custom" ? (
              <button
                type="button"
                onClick={() => setView("presets")}
                className="flex items-center gap-1 text-xs text-foreground hover:text-primary"
              >
                <ChevronDown className="h-3.5 w-3.5" />
                Back to presets...
              </button>
            ) : (
              <span className="text-xs font-medium">Presets</span>
            )}
            <select
              value={tz}
              onChange={(e) => setTz(e.target.value as TzMode)}
              className="h-6 rounded border border-input bg-background px-1 text-[10px] text-muted-foreground outline-none"
              aria-label="Time zone"
            >
              {tzOptions.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </div>

          {view === "presets" ? (
            <div className="pt-1">
              <div className="max-h-[300px] overflow-y-auto py-0.5">
                {PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => applyPreset(preset)}
                    className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                  >
                    <span>{preset.label}</span>
                    {preset.label === label && <span className="text-[10px] text-primary">current</span>}
                  </button>
                ))}
                <div className="my-1 border-t" />
                <button
                  type="button"
                  onClick={() => {
                    setView("custom");
                    setActiveField("from");
                    const p = parts(draftFrom, tz);
                    setViewMonth({ y: p.y, mo: p.mo });
                  }}
                  className="flex w-full items-center rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                >
                  Custom range...
                </button>
                <button
                  type="button"
                  onClick={clearRange}
                  className="flex w-full items-center rounded px-2 py-1.5 text-left text-xs text-muted-foreground hover:bg-muted"
                >
                  Clear date range
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2 pt-2">
              <div>
                <label className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">From</label>
                <button
                  type="button"
                  onClick={() => selectField("from")}
                  className={cn(
                    "mt-0.5 flex h-8 w-full items-center gap-2 rounded border px-2 text-left font-mono text-xs",
                    activeField === "from" ? "border-foreground ring-1 ring-foreground/20" : "border-input hover:bg-muted/40"
                  )}
                >
                  <CalendarRange className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  {formatField(draftFrom, tz)}
                </button>
              </div>
              <div>
                <label className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">To</label>
                <button
                  type="button"
                  onClick={() => selectField("to")}
                  className={cn(
                    "mt-0.5 flex h-8 w-full items-center gap-2 rounded border px-2 text-left font-mono text-xs",
                    activeField === "to" ? "border-foreground ring-1 ring-foreground/20" : "border-input hover:bg-muted/40"
                  )}
                >
                  <CalendarRange className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  {formatField(draftTo, tz)}
                </button>
              </div>

              {rangeInvalid && <p className="text-[10px] text-destructive">From must be before To.</p>}

              {activeField && (
                <CalendarTimePanel
                  value={activeField === "from" ? draftFrom : draftTo}
                  tz={tz}
                  viewMonth={viewMonth}
                  onViewMonth={setViewMonth}
                  onSelectDate={selectDate}
                  onSelectTime={selectTime}
                />
              )}

              <div className="flex items-center justify-between border-t pt-2">
                <button
                  type="button"
                  onClick={clearRange}
                  className="text-[11px] text-muted-foreground hover:text-foreground"
                >
                  Clear range
                </button>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    className="rounded border border-input px-2.5 py-1 text-xs hover:bg-muted"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={applyCustom}
                    disabled={rangeInvalid}
                    className="rounded bg-primary px-2.5 py-1 text-xs text-primary-foreground disabled:opacity-40"
                  >
                    Apply
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function CalendarTimePanel({
  value,
  tz,
  viewMonth,
  onViewMonth,
  onSelectDate,
  onSelectTime,
}: {
  value: Date;
  tz: TzMode;
  viewMonth: { y: number; mo: number };
  onViewMonth: (next: { y: number; mo: number }) => void;
  onSelectDate: (cell: { y: number; mo: number; d: number }) => void;
  onSelectTime: (slot: { h: number; m: number }) => void;
}) {
  const timeListRef = useRef<HTMLDivElement>(null);
  const p = parts(value, tz);
  const today = parts(new Date(), tz);
  const cells = useMemo(() => buildMonthGrid(viewMonth.y, viewMonth.mo, tz), [viewMonth.y, viewMonth.mo, tz]);

  const nearestSlot = Math.max(0, Math.min(TIME_SLOTS.length - 1, Math.round((p.h * 60 + p.mi) / 15)));

  useEffect(() => {
    const list = timeListRef.current;
    if (!list) return;
    const el = list.querySelector(`[data-time-index="${nearestSlot}"]`) as HTMLElement | null;
    if (el) list.scrollTop = Math.max(0, el.offsetTop - list.clientHeight / 2 + el.clientHeight / 2);
  }, [nearestSlot, tz]);

  function shiftMonth(delta: number) {
    const next = new Date(viewMonth.y, viewMonth.mo + delta, 1);
    onViewMonth({ y: next.getFullYear(), mo: next.getMonth() });
  }

  return (
    <div className="flex gap-2 rounded-md border bg-background p-2">
      <div className="min-w-0 flex-1">
        <div className="mb-1 flex items-center justify-between">
          <button type="button" onClick={() => shiftMonth(-1)} className="rounded p-1 hover:bg-muted" aria-label="Previous month">
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <span className="text-xs font-semibold">{MONTHS[viewMonth.mo]} {viewMonth.y}</span>
          <button type="button" onClick={() => shiftMonth(1)} className="rounded p-1 hover:bg-muted" aria-label="Next month">
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="grid grid-cols-7 text-center text-[10px] text-muted-foreground">
          {WEEKDAYS.map((w) => <div key={w} className="py-0.5">{w}</div>)}
        </div>
        <div className="grid grid-cols-7 gap-y-0.5">
          {cells.map((cell) => {
            const selected = dayKey(cell.y, cell.mo, cell.d) === dayKey(p.y, p.mo, p.d);
            const isToday = dayKey(cell.y, cell.mo, cell.d) === dayKey(today.y, today.mo, today.d);
            return (
              <button
                key={`${cell.y}-${cell.mo}-${cell.d}`}
                type="button"
                onClick={() => onSelectDate(cell)}
                className={cn(
                  "mx-auto flex h-7 w-7 items-center justify-center rounded-md text-[11px] transition-colors",
                  !cell.inMonth && "text-muted-foreground/45",
                  selected
                    ? "bg-blue-600 font-semibold text-white hover:bg-blue-600"
                    : "hover:bg-muted",
                  isToday && !selected && "ring-1 ring-inset ring-primary/40"
                )}
              >
                {cell.d}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex w-14 shrink-0 flex-col border-l pl-1.5">
        <div className="pb-1 text-center text-[10px] font-semibold text-muted-foreground">Time</div>
        <div ref={timeListRef} className="max-h-[204px] overflow-y-auto pr-0.5">
          {TIME_SLOTS.map((slot, idx) => {
            const active = p.h === slot.h && p.mi === slot.m;
            return (
              <button
                key={slot.label}
                type="button"
                data-time-index={idx}
                onClick={() => onSelectTime(slot)}
                className={cn(
                  "w-full rounded px-1 py-0.5 text-left font-mono text-[11px] transition-colors",
                  active ? "bg-blue-600 text-white" : "hover:bg-muted"
                )}
              >
                {slot.label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
