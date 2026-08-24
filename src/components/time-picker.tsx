"use client";

import { useEffect, useRef, useState } from "react";
import { Calendar, ChevronDown, Clock, Check, X } from "lucide-react";
import { useTimeTravel, type TimeRange } from "@/lib/use-time-travel";
import { Button } from "@/components/ui/button";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";

const PRESETS: Array<{ key: TimeRange; label: string; days: number }> = [
  { key: "24h", label: "Last 24 Hours", days: 1 },
  { key: "7d", label: "Last 7 Days", days: 7 },
  { key: "14d", label: "Last 14 Days", days: 14 },
  { key: "30d", label: "Last 30 Days", days: 30 },
  { key: "60d", label: "Last 60 Days", days: 60 },
  { key: "90d", label: "Last 90 Days (3 mo)", days: 90 },
  { key: "180d", label: "Last 6 Months", days: 180 },
  { key: "365d", label: "Last 1 Year", days: 365 },
  { key: "YTD", label: "Year to Date", days: 240 },
];

interface TimePickerProps {
  className?: string;
  size?: "sm" | "default";
  align?: "left" | "right";
  showGoButton?: boolean;
  value?: { from?: string; to?: string; days?: number; range?: string };
  onChange?: (val: { from: string; to: string; days: number; range: string; label: string }) => void;
}

export function TimePicker({
  className,
  size = "default",
  align = "right",
  showGoButton = true,
  value,
  onChange,
}: TimePickerProps) {
  const global = useTimeTravel();
  const router = useRouter();
  const [openCustom, setOpenCustom] = useState(false);
  const [mounted, setMounted] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  // Selected value in dropdown
  const currentRange = value?.range || global.range;
  const currentFrom = value?.from || global.from;
  const currentTo = value?.to || global.to;

  const [selectedOption, setSelectedOption] = useState<string>(currentRange || "30d");
  const [fromInput, setFromInput] = useState(currentFrom || "2026-07-22");
  const [toInput, setToInput] = useState(currentTo || "2026-08-21");

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    setSelectedOption(global.range || "30d");
    setFromInput(global.from);
    setToInput(global.to);
  }, [global.range, global.from, global.to]);

  // Click outside listener for custom popover
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpenCustom(false);
      }
    }
    if (openCustom) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [openCustom]);

  const commitRange = (range: TimeRange, customFromDate?: string, customToDate?: string) => {
    if (range === "custom" && customFromDate && customToDate) {
      global.setCustomRange(customFromDate, customToDate);
      if (onChange) {
        const d = Math.max(1, Math.round((new Date(customToDate).getTime() - new Date(customFromDate).getTime()) / 86400000));
        onChange({
          from: customFromDate,
          to: customToDate,
          days: d,
          range: "custom",
          label: `${customFromDate} – ${customToDate}`,
        });
      }
    } else {
      global.setRange(range);
      if (onChange) {
        const p = PRESETS.find((pr) => pr.key === range);
        const now = new Date();
        const to = now.toISOString().slice(0, 10);
        const from = new Date(now.getTime() - (p?.days || 30) * 86400000).toISOString().slice(0, 10);
        onChange({
          from,
          to,
          days: p?.days || 30,
          range,
          label: p?.label || "Last 30 Days",
        });
      }
    }
    try {
      router.refresh();
    } catch {}
  };

  const handleSelectChange = (val: string) => {
    setSelectedOption(val);
    if (val === "custom") {
      setOpenCustom(true);
    } else {
      setOpenCustom(false);
      if (!showGoButton) {
        commitRange(val as TimeRange);
      }
    }
  };

  const handleGo = () => {
    if (selectedOption === "custom") {
      setOpenCustom(true);
    } else {
      commitRange(selectedOption as TimeRange);
    }
  };

  const handleApplyCustom = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!fromInput || !toInput) return;
    commitRange("custom", fromInput, toInput);
    setOpenCustom(false);
  };

  const handleQuickMonth = (monthsAgo: number) => {
    const now = new Date();
    const to = new Date(now.getFullYear(), now.getMonth() - monthsAgo + 1, 0).toISOString().slice(0, 10);
    const from = new Date(now.getFullYear(), now.getMonth() - monthsAgo, 1).toISOString().slice(0, 10);
    setFromInput(from);
    setToInput(to);
  };

  const customLabel = mounted && currentRange === "custom" ? `Custom (${currentFrom.slice(5)} – ${currentTo.slice(5)})` : null;

  return (
    <div ref={ref} className={cn("relative inline-flex items-center", className)}>
      <div
        className={cn(
          "flex items-center gap-2 rounded-md border bg-background text-foreground shadow-sm",
          size === "sm" ? "px-2 py-1 h-8" : "px-2.5 py-1.5 h-9"
        )}
      >
        <Calendar className={cn("text-primary shrink-0", size === "sm" ? "h-3.5 w-3.5" : "h-4 w-4")} />

        <select
          aria-label="Select Time Frame"
          value={selectedOption}
          onChange={(e) => handleSelectChange(e.target.value)}
          className={cn(
            "cursor-pointer bg-transparent font-medium outline-none text-foreground truncate max-w-[150px] sm:max-w-[170px]",
            size === "sm" ? "text-xs" : "text-sm"
          )}
          suppressHydrationWarning
        >
          {customLabel ? <option value="custom">{customLabel}</option> : null}
          {PRESETS.map((p) => (
            <option key={p.key} value={p.key}>
              {p.label}
            </option>
          ))}
          {!customLabel ? <option value="custom">Custom Range…</option> : null}
        </select>

        {showGoButton ? (
          <Button
            size="sm"
            variant="default"
            onClick={handleGo}
            className={cn(
              "font-semibold cursor-pointer shrink-0 bg-primary text-primary-foreground hover:bg-primary/90",
              size === "sm" ? "h-6 px-2 text-[11px]" : "h-7 px-2.5 text-xs"
            )}
          >
            GO
          </Button>
        ) : null}
      </div>

      {/* Custom Date Range Popover */}
      {openCustom ? (
        <div
          className={cn(
            "absolute top-full z-50 mt-1.5 w-[320px] sm:w-[380px] rounded-xl border bg-popover p-4 text-popover-foreground shadow-2xl animate-fade-in-up",
            align === "right" ? "right-0" : "left-0"
          )}
        >
          <div className="flex items-center justify-between border-b pb-2.5 mb-3">
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-primary" />
              <p className="text-sm font-semibold">Custom Date Range</p>
            </div>
            <button
              type="button"
              onClick={() => setOpenCustom(false)}
              className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <form onSubmit={handleApplyCustom} className="space-y-3">
            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-muted-foreground">From Date</label>
                <input
                  type="date"
                  value={fromInput}
                  onChange={(e) => setFromInput(e.target.value)}
                  className="w-full rounded-md border bg-background px-2.5 py-1.5 text-xs font-mono font-medium text-foreground shadow-sm outline-none focus:border-primary focus:ring-1 focus:ring-primary/30"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-medium text-muted-foreground">To Date</label>
                <input
                  type="date"
                  value={toInput}
                  onChange={(e) => setToInput(e.target.value)}
                  className="w-full rounded-md border bg-background px-2.5 py-1.5 text-xs font-mono font-medium text-foreground shadow-sm outline-none focus:border-primary focus:ring-1 focus:ring-primary/30"
                />
              </div>
            </div>

            {/* Quick Month Jumps */}
            <div className="flex items-center gap-2 pt-1 text-xs">
              <span className="text-muted-foreground text-[11px]">Quick:</span>
              <button
                type="button"
                onClick={() => handleQuickMonth(0)}
                className="cursor-pointer text-xs text-primary hover:underline font-medium"
              >
                This Month
              </button>
              <span className="text-muted-foreground">·</span>
              <button
                type="button"
                onClick={() => handleQuickMonth(1)}
                className="cursor-pointer text-xs text-primary hover:underline font-medium"
              >
                Last Month
              </button>
            </div>

            <div className="pt-2 flex items-center justify-end gap-2 border-t mt-2">
              <button
                type="button"
                onClick={() => setOpenCustom(false)}
                className="cursor-pointer rounded-md border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="cursor-pointer rounded-md bg-primary px-3.5 py-1.5 text-xs font-semibold text-primary-foreground shadow-sm hover:bg-primary/90"
              >
                Apply Range
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
}
