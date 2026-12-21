"use client";

import { useSyncExternalStore } from "react";

export type TimeRange = "24h" | "7d" | "30d" | "90d" | "YTD";

interface TimeTravelState {
  range: TimeRange;
  days: number;
  scrubPct: number;
}

const STORAGE_KEY = "es:time-range";

const state: TimeTravelState = {
  range: "30d",
  days: 30,
  scrubPct: 100,
};

try {
  const saved = typeof window !== "undefined" ? (localStorage.getItem(STORAGE_KEY) as TimeRange) : null;
  if (saved && ["24h", "7d", "30d", "90d", "YTD"].includes(saved)) {
    state.range = saved;
    if (saved === "24h") state.days = 1;
    else if (saved === "7d") state.days = 7;
    else if (saved === "30d") state.days = 30;
    else if (saved === "90d") state.days = 90;
    else if (saved === "YTD") state.days = 240;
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

function getSnapshot(): TimeTravelState {
  return state;
}

export function useTimeTravel() {
  const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const setRange = (range: TimeRange) => {
    state.range = range;
    if (range === "24h") state.days = 1;
    else if (range === "7d") state.days = 7;
    else if (range === "30d") state.days = 30;
    else if (range === "90d") state.days = 90;
    else if (range === "YTD") state.days = 240;
    try {
      localStorage.setItem(STORAGE_KEY, range);
    } catch {}
    emit();
  };

  const setScrubPct = (scrubPct: number) => {
    state.scrubPct = scrubPct;
    emit();
  };

  return {
    range: snap.range,
    days: snap.days,
    scrubPct: snap.scrubPct,
    setRange,
    setScrubPct,
  };
}
