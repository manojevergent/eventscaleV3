"use client";

import { useEffect, useMemo, useState } from "react";
import { TrendingDown, TrendingUp, type LucideIcon } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Sparkline } from "@/components/charts";
import { cn } from "@/lib/utils";

interface MetricCardProps {
  title: string;
  value: string;
  sub?: string;
  delta?: number | null;
  deltaLabel?: string;
  spark?: number[];
  icon: LucideIcon;
  iconClass?: string;
  invertDelta?: boolean;
}

function parseValue(value: string) {
  const m = /^(.*?)([+-]?[\d,]+(?:\.\d+)?)(.*)$/.exec(value);
  if (!m) return null;
  return {
    prefix: m[1],
    num: parseFloat(m[2].replace(/,/g, "")),
    suffix: m[3],
    decimals: (m[2].split(".")[1] || "").length,
  };
}

function AnimatedValue({ value }: { value: string }) {
  const parsed = useMemo(() => parseValue(value), [value]);
  const [display, setDisplay] = useState(value);
  const num = parsed?.num;
  const prefix = parsed?.prefix ?? "";
  const suffix = parsed?.suffix ?? "";
  const decimals = parsed?.decimals ?? 0;

  useEffect(() => {
    if (num == null) {
      setDisplay(value);
      return;
    }
    let raf = 0;
    const start = performance.now();
    const duration = 700;
    const opts = { minimumFractionDigits: decimals, maximumFractionDigits: decimals };
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      setDisplay(prefix + (num * eased).toLocaleString("en-US", opts) + suffix);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, num, prefix, suffix, decimals]);

  return <span className="tabular-nums">{display}</span>;
}

// Compact KPI card — deliberately small and sharp-cornered.
export function MetricCard({
  title,
  value,
  sub,
  delta,
  deltaLabel,
  spark,
  icon: Icon,
  iconClass,
  invertDelta,
}: MetricCardProps) {
  const deltaValue = delta ?? 0;
  const flat = delta != null && deltaValue === 0;
  const up = deltaValue > 0;
  const good = invertDelta ? !up : up;
  return (
    <Card className="group overflow-hidden">
      <CardContent className="p-3">
        <div className="flex items-center justify-between gap-2">
          <p className="truncate text-xs font-medium text-muted-foreground">{title}</p>
          <span
            className={cn(
              "flex h-6 w-6 shrink-0 items-center justify-center rounded transition-transform duration-200 group-hover:scale-110",
              iconClass || "bg-primary/10 text-primary"
            )}
          >
            <Icon className="h-3.5 w-3.5" />
          </span>
        </div>
        <div className="mt-1 flex items-baseline gap-1.5">
          <span className="text-lg font-bold leading-none tracking-tight">
            <AnimatedValue value={value} />
          </span>
          {delta != null && !flat ? (
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-px text-[10px] font-semibold",
                good ? "bg-emerald-500/10 text-emerald-600" : "bg-red-500/10 text-red-600"
              )}
            >
              {up ? <TrendingUp className="h-2.5 w-2.5" /> : <TrendingDown className="h-2.5 w-2.5" />}
              {Math.abs(delta)}%
            </span>
          ) : null}
        </div>
        <div className="mt-0.5 flex items-center justify-between gap-2">
          <p className="truncate text-[11px] text-muted-foreground">{sub || deltaLabel || "vs previous period"}</p>
          {spark?.length ? (
            <div className="w-16 shrink-0 opacity-70">
              <Sparkline data={spark} height={20} color={good || delta == null || flat ? "#2563eb" : "#dc2626"} />
            </div>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
