"use client";

import { useSyncExternalStore } from "react";

export type TimeRange =
  | "24h"
  | "7d"
  | "14d"
  | "30d"
  | "60d"
  | "90d"
  | "180d"
  | "365d"
  | "YTD"
  | "custom";

export interface TimeTravelState {
  range: TimeRange;
  days: number;
  from: string; // YYYY-MM-DD
  to: string; // YYYY-MM-DD
  label: string;
  scrubPct: number;
}

const STORAGE_KEY = "es:time-range";
const STORAGE_CUSTOM_KEY = "es:time-custom-range";

function toDateStr(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function computePresetDates(range: TimeRange, customDays?: number): { days: number; from: string; to: string; label: string } {
  const now = new Date();
  const to = toDateStr(now);

  if (range === "24h") {
    const from = toDateStr(new Date(now.getTime() - 86400000));
    return { days: 1, from, to, label: "Last 24 Hours" };
  }
  if (range === "7d") {
    const from = toDateStr(new Date(now.getTime() - 7 * 86400000));
    return { days: 7, from, to, label: "Last 7 Days" };
  }
  if (range === "14d") {
    const from = toDateStr(new Date(now.getTime() - 14 * 86400000));
    return { days: 14, from, to, label: "Last 14 Days" };
  }
  if (range === "30d") {
    const from = toDateStr(new Date(now.getTime() - 30 * 86400000));
    return { days: 30, from, to, label: "Last 30 Days" };
  }
  if (range === "60d") {
    const from = toDateStr(new Date(now.getTime() - 60 * 86400000));
    return { days: 60, from, to, label: "Last 60 Days" };
  }
  if (range === "90d") {
    const from = toDateStr(new Date(now.getTime() - 90 * 86400000));
    return { days: 90, from, to, label: "Last 90 Days (3 mo)" };
  }
  if (range === "180d") {
    const from = toDateStr(new Date(now.getTime() - 180 * 86400000));
    return { days: 180, from, to, label: "Last 6 Months" };
  }
  if (range === "365d") {
    const from = toDateStr(new Date(now.getTime() - 365 * 86400000));
    return { days: 365, from, to, label: "Last 1 Year" };
  }
  if (range === "YTD") {
    const ytdStart = new Date(now.getFullYear(), 0, 1);
    const daysYtd = Math.max(1, Math.round((now.getTime() - ytdStart.getTime()) / 86400000));
    return { days: daysYtd, from: toDateStr(ytdStart), to, label: `YTD (${now.getFullYear()})` };
  }
  if (range === "custom") {
    const d = customDays || 30;
    const from = toDateStr(new Date(now.getTime() - d * 86400000));
    return { days: d, from, to, label: `Custom (${from} – ${to})` };
  }
  return { days: 30, from: toDateStr(new Date(now.getTime() - 30 * 86400000)), to, label: "Last 30 Days" };
}

const initialDates = computePresetDates("30d");

let currentState: TimeTravelState = {
  range: "30d",
  days: initialDates.days,
  from: initialDates.from,
  to: initialDates.to,
  label: initialDates.label,
  scrubPct: 100,
};

try {
  if (typeof window !== "undefined") {
    const saved = localStorage.getItem(STORAGE_KEY) as TimeRange;
    const savedCustom = localStorage.getItem(STORAGE_CUSTOM_KEY);
    if (saved === "custom" && savedCustom) {
      const parsed = JSON.parse(savedCustom);
      if (parsed.from && parsed.to) {
        currentState = {
          ...currentState,
          range: "custom",
          from: parsed.from,
          to: parsed.to,
          days: Math.max(1, Math.round((new Date(parsed.to).getTime() - new Date(parsed.from).getTime()) / 86400000)),
          label: `${parsed.from} – ${parsed.to}`,
        };
      }
    } else if (saved && ["24h", "7d", "14d", "30d", "60d", "90d", "180d", "365d", "YTD"].includes(saved)) {
      const computed = computePresetDates(saved);
      currentState = {
        ...currentState,
        range: saved,
        days: computed.days,
        from: computed.from,
        to: computed.to,
        label: computed.label,
      };
    }
  }
} catch {}

const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

export function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

const DEFAULT_SNAPSHOT: TimeTravelState = {
  range: "30d",
  days: 30,
  from: "2026-07-22",
  to: "2026-08-21",
  label: "Last 30 Days",
  scrubPct: 100,
};

function getSnapshot(): TimeTravelState {
  return currentState;
}

function getServerSnapshot(): TimeTravelState {
  return DEFAULT_SNAPSHOT;
}

export function useTimeTravel() {
  const snap = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  const setRange = (range: TimeRange) => {
    if (range === "custom") return;
    const computed = computePresetDates(range);
    currentState = {
      ...currentState,
      range,
      days: computed.days,
      from: computed.from,
      to: computed.to,
      label: computed.label,
    };
    try {
      localStorage.setItem(STORAGE_KEY, range);
    } catch {}
    emit();
  };

  const setCustomRange = (from: string, to: string) => {
    const fromDate = new Date(from);
    const toDate = new Date(to);
    const d = Math.max(1, Math.round((toDate.getTime() - fromDate.getTime()) / 86400000));
    currentState = {
      ...currentState,
      range: "custom",
      days: d,
      from,
      to,
      label: `${from} – ${to}`,
    };
    try {
      localStorage.setItem(STORAGE_KEY, "custom");
      localStorage.setItem(STORAGE_CUSTOM_KEY, JSON.stringify({ from, to }));
    } catch {}
    emit();
  };

  const setScrubPct = (scrubPct: number) => {
    currentState = {
      ...currentState,
      scrubPct,
    };
    emit();
  };

  return {
    range: snap.range,
    days: snap.days,
    from: snap.from,
    to: snap.to,
    label: snap.label,
    scrubPct: snap.scrubPct,
    setRange,
    setCustomRange,
    setScrubPct,
  };
}
