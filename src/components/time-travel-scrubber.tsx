"use client";

import React, { useEffect, useState } from "react";
import { Clock, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTimeTravel, type TimeRange } from "@/lib/use-time-travel";

export function TimeTravelScrubber() {
  const { range, days, scrubPct, setRange, setScrubPct } = useTimeTravel();
  const [mounted, setMounted] = useState(false);
  const ranges: TimeRange[] = ["24h", "7d", "30d", "90d", "YTD"];

  useEffect(() => {
    setMounted(true);
  }, []);

  const displayDays = mounted ? days : 30;
  const displayRange = mounted ? range : "30d";

  return (
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 transition-all duration-300">
      <div className="flex items-center gap-3 rounded-full border bg-background/95 px-4 py-2 shadow-2xl backdrop-blur supports-[backdrop-filter]:bg-background/80">
        <div className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
          <Clock className="h-4 w-4 text-primary animate-pulse" />
          <span>Time-Travel ({displayDays}d)</span>
        </div>

        <div className="flex items-center gap-1 bg-muted/60 p-0.5 rounded-full">
          {ranges.map((r) => (
            <button
              key={r}
              onClick={() => setRange(r)}
              className={`px-3 py-1 text-xs font-medium rounded-full transition-all cursor-pointer ${
                displayRange === r ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {r}
            </button>
          ))}
        </div>

        <div className="hidden md:flex items-center gap-2 w-48">
          <input
            type="range"
            min="0"
            max="100"
            value={scrubPct}
            onChange={(e) => setScrubPct(Number(e.target.value))}
            className="h-1.5 w-full cursor-pointer accent-primary appearance-none bg-muted rounded-full"
          />
          <span className="text-[10px] font-mono text-muted-foreground w-8 text-right">{scrubPct}%</span>
        </div>

        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 rounded-full cursor-pointer"
          onClick={() => {
            setRange("30d");
            setScrubPct(100);
          }}
          title="Reset to Live"
        >
          <RotateCcw className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}
