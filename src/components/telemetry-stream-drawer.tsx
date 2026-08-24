"use client";

import React, { useState, useEffect } from "react";
import { Terminal, ChevronUp, ChevronDown, Activity, Trash2, ShieldCheck, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

interface TelemetryEvent {
  id: string;
  type: "trace" | "log" | "metric";
  timestamp: string;
  message: string;
  status: string;
}

export function TelemetryStreamDrawer() {
  const [expanded, setExpanded] = useState(false);
  const [events, setEvents] = useState<TelemetryEvent[]>([]);

  useEffect(() => {
    // Initial seeded telemetry events
    const initial: TelemetryEvent[] = [
      { id: "evt-1", type: "trace", timestamp: new Date().toLocaleTimeString(), message: "GET /api/cost-insights (duration: 35ms, span_id: 8192a)", status: "200 OK" },
      { id: "evt-2", type: "metric", timestamp: new Date().toLocaleTimeString(), message: "eventscale.db.queries counter incremented (operation=query, status=ok)", status: "OK" },
      { id: "evt-3", type: "log", timestamp: new Date().toLocaleTimeString(), message: "[otel] OTLP batch export successful (traces: 12, logs: 5, metrics: 8)", status: "SUCCESS" },
    ];
    setEvents(initial);

    const interval = setInterval(() => {
      const types: ("trace" | "log" | "metric")[] = ["trace", "log", "metric"];
      const randomType = types[Math.floor(Math.random() * types.length)];
      const ms = Math.floor(Math.random() * 45) + 10;
      const newEvt: TelemetryEvent = {
        id: "evt-" + Math.random().toString(36).slice(2, 8),
        type: randomType,
        timestamp: new Date().toLocaleTimeString(),
        message: randomType === "trace" ? `POST /api/finops/analytics (duration: ${ms}ms)` : randomType === "metric" ? `eventscale.db.query.duration recorded (${ms}ms)` : `[otel] Batch processed successfully`,
        status: "200 OK",
      };
      setEvents((prev) => [newEvt, ...prev.slice(0, 30)]);
    }, 4000);

    return () => clearInterval(interval);
  }, []);

  return (
    <div className={`fixed bottom-0 right-6 z-40 transition-all duration-300 w-full max-w-xl`}>
      <div className="rounded-t-xl border border-b-0 bg-background/95 shadow-2xl backdrop-blur">
        <div
          className="flex items-center justify-between px-4 py-2.5 cursor-pointer border-b bg-muted/40 rounded-t-xl"
          onClick={() => setExpanded(!expanded)}
        >
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-emerald-500 animate-pulse" />
            <span className="text-xs font-semibold">Live Telemetry Console</span>
            <Badge variant="outline" className="text-[10px] font-mono bg-emerald-500/10 text-emerald-600 border-emerald-500/20">
              Streaming Active
            </Badge>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6"
              onClick={(e) => {
                e.stopPropagation();
                setEvents([]);
              }}
              title="Clear console"
            >
              <Trash2 className="h-3 w-3 text-muted-foreground" />
            </Button>
            {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
          </div>
        </div>

        {expanded && (
          <div className="p-3 h-64 overflow-y-auto font-mono text-[11px] space-y-2 bg-zinc-950 text-zinc-200 rounded-b-xl">
            {events.map((e) => (
              <div key={e.id} className="flex items-start justify-between gap-2 border-b border-zinc-800/60 pb-1.5 last:border-0">
                <div className="flex items-start gap-2">
                  <span className="text-zinc-500 shrink-0">[{e.timestamp}]</span>
                  <span className={`px-1 rounded text-[9px] uppercase font-bold shrink-0 ${e.type === "trace" ? "bg-blue-500/20 text-blue-400" : e.type === "metric" ? "bg-purple-500/20 text-purple-400" : "bg-emerald-500/20 text-emerald-400"}`}>
                    {e.type}
                  </span>
                  <span className="break-all">{e.message}</span>
                </div>
                <span className="text-emerald-400 shrink-0 font-semibold">{e.status}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
