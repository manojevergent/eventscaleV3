"use client";

import React, { useEffect, useState, useMemo } from "react";
import Link from "next/link";
import { CalendarRange, Clock3, Zap, RefreshCw, ChevronRight, ChevronDown, Layers, Server, Plus, X } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LoadingChart } from "@/components/charts";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { fmtCurrency, fmtDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

interface PlannedEvent {
  id: string;
  calendarId: string;
  summary: string;
  description: string;
  location: string;
  startsAt: string;
  endsAt: string;
  region: string;
  customer: string;
  expectedTraffic: number;
  expectedImpact: number;
  preBufferHours: number;
  postBufferHours: number;
  source: string;
  status: "upcoming" | "active" | "past";
  windowCostUsd?: number;
  mapped?: boolean;
}

interface EventCostAnalysis {
  eventId: string;
  customer: string;
  eventSummary: string;
  windowStart: string;
  windowEnd: string;
  preBufferHours: number;
  postBufferHours: number;
  totalCostUsd: number;
  mapped?: boolean;
  mappedAssetsCount?: number;
  monthlyFleetSpend?: number;
  costSource?: "customer-assets" | "unmapped" | "window-empty";
  servicesBreakdown: Array<{ service: string; costUsd: number; sharePct: number; assetCount?: number }>;
  mappedAssets?: Array<{ name: string; resourceId: string; service: string; region: string; resourceType: string; spend: number }>;
  trafficSource: "newrelic-live" | "clickhouse-ledger" | "estimated";
  customerEndpoints?: number;
  trafficStats: {
    expected: number;
    min: number;
    avg: number;
    maxPeak: number;
    vsExpectedPct: number;
    avgResponseMs: number;
    peakP95Ms: number;
    peakP99Ms: number;
  };
}

interface NrTrafficConfig {
  query: string;
  customerRegex: string;
  mergeRules: Array<{ from: string; to: string }>;
  hostMappings: Array<{ pattern: string; customer: string }>;
  ignoredTokens: string[];
}

interface CustomerProbe {
  customer: string;
  min: number;
  avg: number;
  max: number;
  endpoints: number;
  requests: number;
  via: Record<string, number>;
}

interface UnmatchedProbe {
  uri: string;
  host: string;
  appName: string;
  reason: string;
  count: number;
}

export default function PlannedEventsPage() {
  const [events, setEvents] = useState<PlannedEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<"scheduled" | "upcoming" | "active" | "past">("past");
  const [selectedCustomer, setSelectedCustomer] = useState<string>("all");
  const [expandedEventId, setExpandedEventId] = useState<string | null>(null);
  const [analysisMap, setAnalysisMap] = useState<Record<string, EventCostAnalysis>>({});
  const [analyzingId, setAnalyzingId] = useState<string | null>(null);
  // Per-event buffers being edited (staged until Apply; persisted via PATCH).
  const [bufferDrafts, setBufferDrafts] = useState<Record<string, { pre: number; post: number }>>({});
  const [savingBuffers, setSavingBuffers] = useState<string | null>(null);
  const [calendarDialogOpen, setCalendarDialogOpen] = useState(false);
  const [icsInput, setIcsInput] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [oauth, setOauth] = useState<{
    appConfigured: boolean;
    connected: boolean;
    email: string;
    calendarId: string;
    calendarName: string;
  } | null>(null);
  const [calendars, setCalendars] = useState<Array<{ id: string; name: string; primary?: boolean }>>([]);
  const [selectingCal, setSelectingCal] = useState(false);

  // New Relic query config
  const [nrDialogOpen, setNrDialogOpen] = useState(false);
  const [nrCfg, setNrCfg] = useState<NrTrafficConfig>({
    query: "",
    customerRegex: "",
    mergeRules: [],
    hostMappings: [],
    ignoredTokens: [],
  });
  const [nrSaving, setNrSaving] = useState(false);
  const [nrProbing, setNrProbing] = useState(false);
  const [nrProbe, setNrProbe] = useState<{
    customers: CustomerProbe[];
    unmatched?: UnmatchedProbe[];
    totalRequests?: number;
    matchedRequests?: number;
    error?: string;
    windowHours?: number;
  } | null>(null);
  const [nrProbeTab, setNrProbeTab] = useState<"matched" | "ignored">("matched");
  const [knownCustomers, setKnownCustomers] = useState<Array<{ name: string; aliases: string[] }>>([]);
  const [nrSyncing, setNrSyncing] = useState(false);
  const [nrSyncState, setNrSyncState] = useState<{ rows: number; customers: number; newest: string | null } | null>(null);

  useEffect(() => {
    fetch("/api/newrelic/traffic-config")
      .then((r) => r.json())
      .then((j) => {
        if (j.config) {
          setNrCfg({
            query: j.config.query || "",
            customerRegex: j.config.customerRegex || "",
            mergeRules: j.config.mergeRules || [],
            hostMappings: j.config.hostMappings || [],
            ignoredTokens: j.config.ignoredTokens || [],
          });
        }
        if (j.knownCustomers) setKnownCustomers(j.knownCustomers);
      })
      .catch(() => {});
    fetch("/api/newrelic/sync-traffic")
      .then((r) => r.json())
      .then((j) => {
        if (j.ok) setNrSyncState({ rows: j.rows, customers: j.customers, newest: j.newest });
      })
      .catch(() => {});
  }, []);

  async function syncTrafficNow() {
    setNrSyncing(true);
    try {
      const res = await fetch("/api/newrelic/sync-traffic", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hours: 168 }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Sync failed");
      toast.success("Traffic synced to ClickHouse", {
        description: `${json.rowsWritten.toLocaleString()} rows · ${json.customersWritten} customers · ${json.ignoredRows} ignored rows`,
      });
      setNrSyncState({ rows: json.rowsWritten, customers: json.customersWritten, newest: json.newestTimestamp || null });
    } catch (e: unknown) {
      toast.error("Traffic sync failed", { description: e instanceof Error ? e.message : "Unknown error" });
    } finally {
      setNrSyncing(false);
    }
  }

  async function handleConnectCalendar() {
    if (!icsInput.trim()) {
      window.location.href = "/api/calendar/oauth";
      return;
    }
    setConnecting(true);
    try {
      const res = await fetch("/api/calendar/events", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ raw: icsInput }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.detail || json.error || "Calendar import failed");
      toast.success("Calendar imported", { description: json.detail || `Imported ${json.imported ?? 0} event(s).` });
      setCalendarDialogOpen(false);
      setIcsInput("");
      loadEvents();
    } catch (e: unknown) {
      toast.error("Calendar import failed", { description: e instanceof Error ? e.message : "Unknown error" });
    } finally {
      setConnecting(false);
    }
  }

  async function syncGoogle() {
    setConnecting(true);
    try {
      const res = await fetch("/api/calendar/events", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "google" }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.detail || json.error || "Calendar sync failed");
      toast.success("Calendar synced", { description: json.detail || `Synced ${json.imported ?? 0} event(s).` });
      loadEvents();
    } catch (e: unknown) {
      toast.error("Calendar sync failed", { description: e instanceof Error ? e.message : "Unknown error" });
    } finally {
      setConnecting(false);
    }
  }

  async function disconnectGoogle() {
    setConnecting(true);
    try {
      const res = await fetch("/api/calendar/events", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "disconnect" }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Disconnect failed");
      toast.success("Google Calendar disconnected");
      loadEvents();
    } catch (e: unknown) {
      toast.error("Disconnect failed", { description: e instanceof Error ? e.message : "Unknown error" });
    } finally {
      setConnecting(false);
    }
  }

  async function loadEvents() {
    setLoading(true);
    try {
      const res = await fetch("/api/calendar/events?withCost=1");
      const json = await res.json();
      setEvents(json.events || []);
      setOauth(json.oauth || null);
      if (json.oauth?.connected) loadCalendars();
      if (json.costs) setAnalysisMap(json.costs);
    } catch {
      setEvents([]);
    } finally {
      setLoading(false);
    }
  }

  async function loadCalendars() {
    try {
      const res = await fetch("/api/calendar/oauth/calendars");
      const json = await res.json();
      if (!json.ok) return;
      let list: Array<{ id: string; name: string; primary?: boolean }> = json.calendars || [];
      if (json.selectedId && !list.some((c: { id: string }) => c.id === json.selectedId)) {
        list = [{ id: json.selectedId, name: json.selectedName || "Selected calendar" }, ...list];
      }
      setCalendars(list);
    } catch {
      // ignore
    }
  }

  async function selectCalendar(calId: string) {
    const name = calendars.find((c) => c.id === calId)?.name || "";
    setSelectingCal(true);
    try {
      const res = await fetch("/api/calendar/oauth/calendars", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ calendarId: calId, name }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.detail || json.error || "Failed to select calendar");
      toast.success("Calendar selected", { description: json.detail || `Synced from ${name}.` });
      setOauth((prev) => (prev ? { ...prev, calendarId: calId, calendarName: name } : prev));
      loadEvents();
    } catch (e: unknown) {
      toast.error("Calendar select failed", { description: e instanceof Error ? e.message : "Unknown error" });
    } finally {
      setSelectingCal(false);
    }
  }

  useEffect(() => {
    loadEvents();
  }, []);

  useEffect(() => {
    const url = new URL(window.location.href);
    const gcal = url.searchParams.get("gcal");
    if (!gcal) return;
    if (gcal === "ok") toast.success("Google Calendar connected", { description: "Pick which calendar to sync below." });
    if (gcal === "error") toast.error("Google Calendar OAuth failed", { description: url.searchParams.get("detail") || "Try again." });
    url.searchParams.delete("gcal");
    url.searchParams.delete("detail");
    window.history.replaceState({}, "", url.pathname + url.search);
  }, []);

  const customers = useMemo(() => {
    const set = new Set(events.map((e) => e.customer));
    return Array.from(set).filter(Boolean);
  }, [events]);

  const filteredEvents = useMemo(() => {
    return events.filter((e) => {
      if (selectedCustomer !== "all" && e.customer !== selectedCustomer) return false;
      if (tab === "scheduled" || tab === "upcoming") return e.status === "upcoming";
      if (tab === "active") return e.status === "active";
      if (tab === "past") return e.status === "past";
      return true;
    });
  }, [events, tab, selectedCustomer]);

  async function runAnalysis(ev: PlannedEvent, pre: number, post: number) {
    setAnalyzingId(ev.id);
    try {
      const res = await fetch(`/api/calendar/event-cost?eventId=${ev.id}&preBuffer=${pre}&postBuffer=${post}`);
      const json = await res.json();
      if (json.ok) {
        setAnalysisMap((prev) => ({ ...prev, [ev.id]: json.analysis }));
      }
    } catch (err) {
      console.error(err);
    } finally {
      setAnalyzingId(null);
    }
  }

  async function toggleExpand(ev: PlannedEvent) {
    if (expandedEventId === ev.id) {
      setExpandedEventId(null);
      return;
    }
    setExpandedEventId(ev.id);
    setBufferDrafts((prev) => ({ ...prev, [ev.id]: { pre: ev.preBufferHours ?? 2, post: ev.postBufferHours ?? 1 } }));
    if (!analysisMap[ev.id]?.servicesBreakdown?.length) {
      await runAnalysis(ev, ev.preBufferHours ?? 2, ev.postBufferHours ?? 1);
    }
  }

  // Persist this event's own pre/post window, then re-correlate with it.
  async function applyBuffers(ev: PlannedEvent) {
    const draft = bufferDrafts[ev.id];
    if (!draft) return;
    setSavingBuffers(ev.id);
    try {
      const res = await fetch("/api/calendar/events", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventId: ev.id, preBufferHours: draft.pre, postBufferHours: draft.post }),
      });
      const json = await res.json();
      if (!json.ok && json.error) throw new Error(json.error);
      toast.success("Event window updated", { description: `+${draft.pre}h pre / +${draft.post}h post for this event.` });
      setEvents((prev) => prev.map((e) => (e.id === ev.id ? { ...e, preBufferHours: draft.pre, postBufferHours: draft.post } : e)));
      await runAnalysis(ev, draft.pre, draft.post);
    } catch (e: unknown) {
      toast.error("Failed to save window", { description: e instanceof Error ? e.message : "Unknown error" });
    } finally {
      setSavingBuffers(null);
    }
  }

  async function saveNrConfig() {
    setNrSaving(true);
    try {
      const res = await fetch("/api/newrelic/traffic-config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(nrCfg),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Save failed");
      toast.success("New Relic query saved", { description: "Event traffic correlation now uses this query." });
    } catch (e: unknown) {
      toast.error("Save failed", { description: e instanceof Error ? e.message : "Unknown error" });
    } finally {
      setNrSaving(false);
    }
  }

  async function probeCustomers() {
    setNrProbing(true);
    setNrProbe(null);
    try {
      const res = await fetch("/api/newrelic/traffic-config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hours: 24 }),
      });
      const json = await res.json();
      setNrProbe({
        customers: json.customers || [],
        unmatched: json.unmatched || [],
        totalRequests: json.totalRequests,
        matchedRequests: json.matchedRequests,
        error: json.error,
        windowHours: json.windowHours,
      });
      setNrProbeTab("matched");
    } catch (e: unknown) {
      setNrProbe({ customers: [], error: e instanceof Error ? e.message : "Probe failed" });
    } finally {
      setNrProbing(false);
    }
  }

  // Merge rule helpers
  function addMergeRule() {
    setNrCfg((p) => ({ ...p, mergeRules: [...p.mergeRules, { from: "", to: "" }] }));
  }
  function updateMergeRule(i: number, field: "from" | "to", value: string) {
    setNrCfg((p) => ({
      ...p,
      mergeRules: p.mergeRules.map((r, idx) => (idx === i ? { ...r, [field]: value } : r)),
    }));
  }
  function removeMergeRule(i: number) {
    setNrCfg((p) => ({ ...p, mergeRules: p.mergeRules.filter((_, idx) => idx !== i) }));
  }

  // Host mapping helpers
  function addHostMapping() {
    setNrCfg((p) => ({ ...p, hostMappings: [...p.hostMappings, { pattern: "", customer: "" }] }));
  }
  function updateHostMapping(i: number, field: "pattern" | "customer", value: string) {
    setNrCfg((p) => ({
      ...p,
      hostMappings: p.hostMappings.map((h, idx) => (idx === i ? { ...h, [field]: value } : h)),
    }));
  }
  function removeHostMapping(i: number) {
    setNrCfg((p) => ({ ...p, hostMappings: p.hostMappings.filter((_, idx) => idx !== i) }));
  }

  // Ignored token helpers
  function addIgnoredToken(token: string) {
    const t = token.trim().toLowerCase();
    if (!t || nrCfg.ignoredTokens.includes(t)) return;
    setNrCfg((p) => ({ ...p, ignoredTokens: [...p.ignoredTokens, t] }));
  }
  function removeIgnoredToken(token: string) {
    setNrCfg((p) => ({ ...p, ignoredTokens: p.ignoredTokens.filter((t) => t !== token) }));
  }

  // Suggest a host mapping from an unmatched sample: pick the most distinctive
  // host token that matches a known customer, or leave the pattern blank.
  function suggestHostMapping(host: string) {
    const tokens = host.toLowerCase().split(/[.\-_]+/).filter(Boolean);
    const known = new Set(knownCustomers.flatMap((c) => [c.name.toLowerCase(), ...c.aliases]));
    const hit = tokens.find((t) => known.has(t));
    addHostMapping();
    setNrCfg((p) => {
      const mappings = [...p.hostMappings];
      const last = mappings.length - 1;
      mappings[last] = {
        pattern: hit || host.split(".")[0],
        customer: hit ? knownCustomers.find((c) => c.name.toLowerCase() === hit || c.aliases.includes(hit))?.name || hit : "",
      };
      return { ...p, hostMappings: mappings };
    });
  }

  function fmtTraffic(n: number) {
    if (n >= 1000000) return (n / 1000000).toFixed(1) + "M";
    if (n >= 1000) return Math.round(n / 1000) + "k";
    return String(n);
  }

  function fmtEventDateRange(startsAt: string, endsAt: string): { date: string; time: string } {
    try {
      const s = new Date(startsAt);
      const e = new Date(endsAt);
      const dateStr = s.toLocaleDateString("en-US", { month: "short", day: "numeric" });
      const startTime = s.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
      const endTime = e.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
      return {
        date: dateStr,
        time: `${startTime} – ${endTime}`,
      };
    } catch {
      return { date: startsAt.slice(0, 10), time: startsAt.slice(11, 16) };
    }
  }

  return (
    <div className="space-y-6 pb-16">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Evergent — Events & Calendar Cost Sync</h1>
          <p className="text-sm text-muted-foreground">
            OAuth-sync a Google Calendar you choose, map titles to customers from{" "}
            <Link href="/dashboard/assets-mapping" className="text-primary underline-offset-2 hover:underline">
              Assets mapping
            </Link>
            , then show that customer’s Cost Explorer spend for the event window plus pre/post buffers.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setNrDialogOpen(true)} className="gap-2">
            <Zap className="h-4 w-4 text-violet-600" /> New Relic queries
          </Button>
          {oauth?.connected ? (
            <Button variant="outline" size="sm" onClick={disconnectGoogle} disabled={connecting} className="gap-2">
              Disconnect Calendar
            </Button>
          ) : (
            <Button variant="outline" size="sm" onClick={() => setCalendarDialogOpen(true)} className="gap-2">
              <CalendarRange className="h-4 w-4 text-primary" /> Connect Google Calendar
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={oauth?.connected ? syncGoogle : loadEvents} disabled={loading || connecting} className="gap-2">
            <RefreshCw className={`h-4 w-4 ${loading || connecting ? "animate-spin" : ""}`} /> {oauth?.connected ? "Sync Calendar" : "Refresh"}
          </Button>
        </div>
      </div>

      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4 text-xs">
        <Card className="p-3 bg-card flex flex-col justify-between">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Google Calendar</p>
            <p className="text-sm font-bold text-foreground truncate mt-0.5" title={oauth?.calendarName}>
              {oauth?.connected ? oauth.calendarName || "Connected" : "Not connected"}
            </p>
          </div>
          {oauth?.connected ? (
            <div className="mt-2">
              <select
                id="cal-select"
                className="w-full rounded border border-input bg-background px-2 py-1 text-[11px] text-foreground outline-none cursor-pointer"
                value={oauth.calendarId || ""}
                disabled={selectingCal}
                onChange={(e) => selectCalendar(e.target.value)}
              >
                {calendars.length === 0 && <option value="">Loading calendars…</option>}
                {calendars.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <p className="mt-1 text-[11px] text-muted-foreground">Connect with Google OAuth to sync.</p>
          )}
        </Card>

        <Card className="p-3 bg-card flex flex-col justify-between">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Mapped Events</p>
            <p className="text-xl font-bold font-mono text-foreground mt-0.5">
              {events.filter((e) => e.customer && e.customer !== "Unmapped").length}{" "}
              <span className="text-xs font-normal text-muted-foreground font-sans">/ {events.length}</span>
            </p>
          </div>
          <p className="text-[11px] text-muted-foreground mt-1">Titles matched to customer mappings.</p>
        </Card>

        <Card className="p-3 bg-card flex flex-col justify-between">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Unmapped Events</p>
            <p className="text-xl font-bold font-mono text-foreground mt-0.5">
              {events.filter((e) => !e.customer || e.customer === "Unmapped").length}
            </p>
          </div>
          <p className="text-[11px] text-muted-foreground mt-1">
            Map titles on{" "}
            <Link href="/dashboard/assets-mapping" className="text-primary hover:underline font-medium">
              Assets mapping
            </Link>.
          </p>
        </Card>

        <Card className="p-3 bg-card flex flex-col justify-between">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Mapped Window Spend</p>
            <p className="text-xl font-bold font-mono text-emerald-600 mt-0.5">
              {fmtCurrency(
                filteredEvents.reduce((s, e) => s + (analysisMap[e.id]?.totalCostUsd ?? e.windowCostUsd ?? 0), 0)
              )}
            </p>
          </div>
          <p className="text-[11px] text-muted-foreground mt-1">Cost Explorer spend in this view.</p>
        </Card>
      </div>

      {/* Customer filter pills */}
      <div className="flex flex-wrap items-center gap-1.5 pb-2 border-b">
        <button
          onClick={() => setSelectedCustomer("all")}
          className={cn("cursor-pointer rounded-md px-3 py-1 text-xs font-medium transition-colors", selectedCustomer === "all" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-muted/70")}
        >
          All customers ({events.length})
        </button>
        {customers.map((c) => {
          const count = events.filter((e) => e.customer === c).length;
          return (
            <button
              key={c}
              onClick={() => setSelectedCustomer(c)}
              className={cn("cursor-pointer rounded-md px-3 py-1 text-xs font-medium transition-colors", selectedCustomer === c ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-muted/70")}
            >
              {c} ({count})
            </button>
          );
        })}
      </div>

      {/* Lifecycle Tabs */}
      <div className="flex items-center gap-2 border-b pb-3">
        {(["scheduled", "upcoming", "active", "past"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={cn("cursor-pointer border-b-2 px-3 pb-2 text-sm font-medium capitalize transition-colors", tab === t ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground")}
          >
            {t} ({events.filter((e) => (t === "scheduled" || t === "upcoming" ? e.status === "upcoming" : t === "active" ? e.status === "active" : e.status === "past")).length})
          </button>
        ))}
      </div>

      {/* Events Table */}
      <Card>
        <CardContent className="p-0">
          {loading ? (
            <LoadingChart height={240} label="Syncing Google Calendar & Cost Explorer..." />
          ) : filteredEvents.length === 0 ? (
            <p className="py-16 text-center text-sm text-muted-foreground">No events found in this view.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b bg-muted/30 text-left text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    <th className="px-3 py-2">Customer</th>
                    <th className="px-3 py-2">Event</th>
                    <th className="px-3 py-2">Start — End</th>
                    <th className="px-2.5 py-2 text-center">Status</th>
                    <th className="px-2.5 py-2 text-right">Window Cost</th>
                    <th className="px-2.5 py-2 text-right">Expected</th>
                    <th className="px-2.5 py-2 text-right">Min</th>
                    <th className="px-2.5 py-2 text-right">Avg</th>
                    <th className="px-2.5 py-2 text-right">Max (Peak)</th>
                    <th className="px-3 py-2 text-right">vs Expected</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {filteredEvents.map((ev) => {
                    const isExpanded = expandedEventId === ev.id;
                    const an = analysisMap[ev.id];
                    const stats = an?.trafficStats;
                    const cleanCustomer = ev.customer?.replace(/:+$/, "").trim() || "Unmapped";
                    const range = fmtEventDateRange(ev.startsAt, ev.endsAt);

                    return (
                      <React.Fragment key={ev.id}>
                        <tr
                          onClick={() => toggleExpand(ev)}
                          className={cn(
                            "cursor-pointer transition-colors hover:bg-muted/40",
                            isExpanded ? "bg-muted/50" : "hover:bg-muted/20"
                          )}
                        >
                          <td className="px-3 py-1.5 font-semibold text-foreground whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              {isExpanded ? (
                                <ChevronDown className="h-3.5 w-3.5 text-primary shrink-0" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                              )}
                              <span className="truncate max-w-[120px]" title={cleanCustomer}>
                                {cleanCustomer}
                              </span>
                            </div>
                          </td>
                          <td className="px-3 py-1.5 font-medium text-foreground max-w-[320px]">
                            <p className="truncate text-xs" title={ev.summary}>
                              {ev.summary}
                            </p>
                          </td>
                          <td className="px-3 py-1.5 whitespace-nowrap">
                            <span className="font-mono text-[11px] font-semibold text-foreground block leading-tight">
                              {range.date}
                            </span>
                            <span className="font-mono text-[10px] text-muted-foreground block leading-tight">
                              {range.time}
                            </span>
                          </td>
                          <td className="px-2.5 py-1.5 text-center whitespace-nowrap">
                            <Badge
                              variant={
                                ev.status === "active"
                                  ? "destructive"
                                  : ev.status === "upcoming"
                                  ? "default"
                                  : "secondary"
                              }
                              className="text-[10px] px-1.5 py-0 font-semibold uppercase tracking-wider"
                            >
                              {ev.status}
                            </Badge>
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono font-bold text-emerald-600 whitespace-nowrap">
                            {ev.customer && ev.customer !== "Unmapped"
                              ? fmtCurrency(analysisMap[ev.id]?.totalCostUsd ?? ev.windowCostUsd ?? 0)
                              : "—"}
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono font-medium text-foreground whitespace-nowrap">
                            {fmtTraffic(ev.expectedTraffic)}
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono text-muted-foreground whitespace-nowrap">
                            {stats ? fmtTraffic(stats.min) : "—"}
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono text-foreground whitespace-nowrap">
                            {stats ? fmtTraffic(stats.avg) : "—"}
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono font-bold text-primary whitespace-nowrap">
                            {stats ? fmtTraffic(stats.maxPeak) : fmtTraffic(Math.round(ev.expectedTraffic * 1.1))}
                          </td>
                          <td
                            className={cn(
                              "px-3 py-1.5 text-right font-mono text-[11px] font-semibold whitespace-nowrap",
                              stats && stats.vsExpectedPct > 0 ? "text-red-500" : "text-emerald-500"
                            )}
                          >
                            {stats ? `${stats.vsExpectedPct > 0 ? "+" : ""}${stats.vsExpectedPct}%` : "—"}
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="bg-muted/20 border-b">
                            <td colSpan={10} className="p-4">
                              <div className="rounded-xl border bg-card p-4 space-y-4 shadow-inner">
                                <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-3">
                                  <div>
                                    <h3 className="font-bold text-base flex items-center gap-2">
                                      Customer spend for <span className="text-primary">[{ev.customer} — {ev.summary}]</span>
                                    </h3>
                                    <p className="text-xs text-muted-foreground">
                                      Cost Explorer spend on assets mapped to this customer from {fmtDateTime(an?.windowStart || ev.startsAt)} to {fmtDateTime(an?.windowEnd || ev.endsAt)} (event hours plus pre/post buffer).
                                    </p>
                                  </div>
                                  <div className="text-right">
                                    <span className="text-xs text-muted-foreground block">Buffered window cost</span>
                                    <span className="text-xl font-bold font-mono text-emerald-600">
                                      {analyzingId === ev.id
                                        ? "Analyzing..."
                                        : ev.customer === "Unmapped"
                                          ? "Unmapped"
                                          : fmtCurrency(an?.totalCostUsd ?? ev.windowCostUsd ?? 0)}
                                    </span>
                                  </div>
                                </div>

                                {/* Per-event analysis window */}
                                <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-background px-3 py-2.5">
                                  <Clock3 className="h-4 w-4 text-primary" />
                                  <span className="text-xs font-medium">This event's window:</span>
                                  <span className="text-xs text-muted-foreground">pre-buffer</span>
                                  <input
                                    type="number"
                                    min={0}
                                    max={48}
                                    value={bufferDrafts[ev.id]?.pre ?? ev.preBufferHours ?? 2}
                                    onChange={(e) =>
                                      setBufferDrafts((prev) => ({
                                        ...prev,
                                        [ev.id]: { pre: Number(e.target.value), post: prev[ev.id]?.post ?? ev.postBufferHours ?? 1 },
                                      }))
                                    }
                                    className="w-14 rounded bg-muted px-1.5 py-1 text-center font-mono text-xs"
                                    aria-label="Pre-event buffer hours"
                                  />
                                  <span className="text-xs text-muted-foreground">h · post-buffer</span>
                                  <input
                                    type="number"
                                    min={0}
                                    max={48}
                                    value={bufferDrafts[ev.id]?.post ?? ev.postBufferHours ?? 1}
                                    onChange={(e) =>
                                      setBufferDrafts((prev) => ({
                                        ...prev,
                                        [ev.id]: { pre: prev[ev.id]?.pre ?? ev.preBufferHours ?? 2, post: Number(e.target.value) },
                                      }))
                                    }
                                    className="w-14 rounded bg-muted px-1.5 py-1 text-center font-mono text-xs"
                                    aria-label="Post-event buffer hours"
                                  />
                                  <span className="text-xs text-muted-foreground">h</span>
                                  <Button
                                    size="sm"
                                    className="ml-auto h-7 px-3 text-xs"
                                    onClick={() => applyBuffers(ev)}
                                    disabled={savingBuffers === ev.id}
                                  >
                                    {savingBuffers === ev.id ? "Applying…" : "Apply window & re-analyze"}
                                  </Button>
                                </div>

                                {an?.trafficSource ? (
                                  <div className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                                    Traffic source:{" "}
                                    <Badge variant="outline" className="ml-1 text-[10px]">
                                      {an.trafficSource === "newrelic-live"
                                        ? `Live New Relic${an.customerEndpoints ? ` · ${an.customerEndpoints} endpoint(s)` : ""}`
                                        : an.trafficSource === "clickhouse-ledger"
                                          ? "New Relic ledger (ClickHouse)"
                                          : "Estimated"}
                                    </Badge>
                                  </div>
                                ) : null}

                                {analyzingId === ev.id ? (
                                  <LoadingChart height={120} label="Loading mapped customer spend & assets for this window..." />
                                ) : ev.customer === "Unmapped" ? (
                                  <p className="text-sm text-muted-foreground">
                                    This calendar title did not match a customer. Add customer aliases on{" "}
                                    <Link href="/dashboard/assets-mapping" className="text-primary hover:underline">
                                      Assets mapping
                                    </Link>{" "}
                                    and map that customer’s ASGs/assets, then re-sync.
                                  </p>
                                ) : (an?.servicesBreakdown || []).length === 0 ? (
                                  <p className="text-sm text-muted-foreground">
                                    No mapped spend in this buffered window yet. Confirm assets for {ev.customer} on{" "}
                                    <Link href="/dashboard/assets-mapping" className="text-primary hover:underline">
                                      Assets mapping
                                    </Link>{" "}
                                    and that Cost Explorer data covers these hours.
                                  </p>
                                ) : (
                                  <div className="space-y-4">
                                    {/* Mapped Fleet Summary Banner */}
                                    {an?.mappedAssetsCount ? (
                                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/40 px-3 py-2 text-xs">
                                        <div className="flex items-center gap-2">
                                          <Server className="h-4 w-4 text-primary shrink-0" />
                                          <span className="font-semibold text-foreground">
                                            {ev.customer} Cloud Footprint:
                                          </span>
                                          <Badge variant="secondary" className="font-mono text-[10px] font-semibold">
                                            {an.mappedAssetsCount} mapped asset{an.mappedAssetsCount > 1 ? "s" : ""}
                                          </Badge>
                                          <span className="text-muted-foreground">
                                            ({fmtCurrency(an.monthlyFleetSpend)}/mo fleet run rate)
                                          </span>
                                        </div>
                                        <Link
                                          href="/dashboard/assets-mapping"
                                          className="text-primary hover:underline font-medium text-[11px]"
                                        >
                                          View on Assets Mapping →
                                        </Link>
                                      </div>
                                    ) : null}

                                    {/* Service Breakdown Cards */}
                                    <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-3">
                                      {(an?.servicesBreakdown || []).map((sb, i) => (
                                        <div key={i} className="rounded-lg border bg-background p-3 space-y-2 shadow-sm">
                                          <div className="flex items-center justify-between">
                                            <span className="text-xs font-semibold flex items-center gap-1.5 truncate">
                                              <Layers className="h-3.5 w-3.5 text-primary shrink-0" />
                                              <span className="truncate">{sb.service}</span>
                                            </span>
                                            <Badge variant="outline" className="text-[10px] font-mono shrink-0">
                                              {sb.sharePct}%
                                            </Badge>
                                          </div>
                                          <div className="flex items-baseline justify-between">
                                            <p className="text-lg font-mono font-bold text-foreground">
                                              {fmtCurrency(sb.costUsd)}
                                            </p>
                                            {sb.assetCount ? (
                                              <span className="text-[11px] text-muted-foreground font-mono">
                                                {sb.assetCount} asset{sb.assetCount > 1 ? "s" : ""}
                                              </span>
                                            ) : null}
                                          </div>
                                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                                            <div
                                              className="h-full bg-primary rounded-full transition-all"
                                              style={{ width: `${sb.sharePct}%` }}
                                            />
                                          </div>
                                        </div>
                                      ))}
                                    </div>

                                    {/* Expandable Mapped Assets Fleet Table */}
                                    {an?.mappedAssets && an.mappedAssets.length > 0 ? (
                                      <div className="rounded-lg border bg-muted/20 p-3 space-y-2">
                                        <div className="flex items-center justify-between text-xs">
                                          <span className="font-semibold text-foreground flex items-center gap-1.5">
                                            <Server className="h-3.5 w-3.5 text-primary" />
                                            <span>
                                              Mapped Assets for {ev.customer} ({an.mappedAssets.length}
                                              {an.mappedAssetsCount > an.mappedAssets.length
                                                ? ` of ${an.mappedAssetsCount}`
                                                : ""}
                                              ):
                                            </span>
                                          </span>
                                        </div>
                                        <div className="max-h-48 overflow-y-auto space-y-1 text-[11px] font-mono">
                                          {an.mappedAssets.map((asset, ai) => (
                                            <div
                                              key={ai}
                                              className="flex items-center justify-between gap-3 rounded bg-background/80 px-2.5 py-1.5 border border-border/50"
                                            >
                                              <div className="flex items-center gap-2 truncate">
                                                <span className="h-1.5 w-1.5 rounded-full bg-primary shrink-0" />
                                                <span className="font-semibold text-foreground truncate font-sans">
                                                  {asset.name}
                                                </span>
                                                <span className="text-muted-foreground truncate max-w-[150px]">
                                                  ({asset.resourceId})
                                                </span>
                                              </div>
                                              <div className="flex items-center gap-3 shrink-0 text-muted-foreground">
                                                <span>{asset.service}</span>
                                                <span>{asset.resourceType}</span>
                                                <span>{asset.region}</span>
                                                <span className="font-semibold text-foreground">
                                                  {fmtCurrency(asset.spend)}/mo
                                                </span>
                                              </div>
                                            </div>
                                          ))}
                                        </div>
                                      </div>
                                    ) : null}
                                  </div>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
      <Dialog open={calendarDialogOpen} onOpenChange={setCalendarDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CalendarRange className="h-5 w-5 text-primary" /> Connect Google Calendar
            </DialogTitle>
            <DialogDescription>
              Sign in with Google OAuth. After connecting, select which calendar to sync; titles are mapped to customers from Assets mapping.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <Button className="w-full" onClick={() => (window.location.href = "/api/calendar/oauth")}>
              Continue with Google OAuth
            </Button>
            <div className="space-y-1.5">
              <Label htmlFor="ics-feed">Optional: paste .ics as a fallback</Label>
              <textarea
                id="ics-feed"
                rows={4}
                className="w-full rounded-md border bg-background p-3 text-xs font-mono outline-none"
                placeholder="BEGIN:VEVENT..."
                value={icsInput}
                onChange={(e) => setIcsInput(e.target.value)}
              />
            </div>
          </div>

          <DialogFooter>
            <Button onClick={handleConnectCalendar} disabled={connecting}>
              {connecting ? "Importing..." : icsInput.trim() ? "Import ICS Events" : "Continue with Google OAuth"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={nrDialogOpen} onOpenChange={setNrDialogOpen}>
        <DialogContent className="max-w-3xl max-h-[88vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Zap className="h-5 w-5 text-violet-600" /> New Relic — traffic &amp; customer parsing
            </DialogTitle>
            <DialogDescription>
              NRQL facets on <code className="rounded bg-muted px-1">request.uri, request.headers.host, appName</code>. Customers
              are parsed from the URI (<code className="rounded bg-muted px-1">…/ra/sony/jusPayNotification</code> →{" "}
              <code className="rounded bg-muted px-1">sony</code>), validated against your Assets-mapping customers, merged
              (<code className="rounded bg-muted px-1">sonyv2</code> → <code className="rounded bg-muted px-1">sony</code>), and
              fall back to the request host (<code className="rounded bg-muted px-1">rest-prod-astro.evergent.com</code> →{" "}
              <code className="rounded bg-muted px-1">astro</code>). Rows with dots, query strings or unknown tokens are ignored.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-5">
            {/* 1. NRQL */}
            <div className="space-y-1.5">
              <Label htmlFor="nrq">NRQL query (use {"{start}"} / {"{end}"} placeholders, or they are appended)</Label>
              <textarea
                id="nrq"
                rows={4}
                className="w-full rounded-md border bg-background p-3 font-mono text-xs outline-none"
                placeholder="SELECT count(*) FROM Transaction WHERE appName NOT LIKE '%load%' FACET request.uri, request.headers.host, appName"
                value={nrCfg.query}
                onChange={(e) => setNrCfg((p) => ({ ...p, query: e.target.value }))}
              />
              <p className="text-[11px] text-muted-foreground">
                Optional aliases if you use rate(): <code>minRpm</code>, <code>avgRpm</code>, <code>maxRpm</code> (+{" "}
                <code>respMs</code>, <code>p95</code>). Plain <code>count(*)</code> is auto-converted to requests/min.
              </p>
            </div>

            {/* 2. Optional custom regex */}
            <details className="rounded-lg border p-3">
              <summary className="cursor-pointer text-xs font-semibold text-foreground">
                Advanced: custom extraction regex (optional)
              </summary>
              <div className="pt-3 space-y-1.5">
                <Input
                  className="font-mono text-xs"
                  value={nrCfg.customerRegex}
                  onChange={(e) => setNrCfg((p) => ({ ...p, customerRegex: e.target.value }))}
                  placeholder="^\\/+([A-Za-z0-9_.-]+)  (capture group 1 = customer; blank = smart parser)"
                />
                <p className="text-[11px] text-muted-foreground">
                  Leave blank to use the built-in smart parser (URI → merge rules → version strip → host → appName).
                </p>
              </div>
            </details>

            {/* 3. Merge rules */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold">
                  Merge rules — fold versions into one customer
                </Label>
                <Button size="sm" variant="outline" onClick={addMergeRule} className="h-7 text-[11px] gap-1">
                  <Plus className="h-3 w-3" /> Add rule
                </Button>
              </div>
              {nrCfg.mergeRules.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">
                  e.g. <code className="rounded bg-muted px-1">sonyv2 → sony</code>. Version suffixes (sonyv2, astro-v3) are
                  also auto-merged when the base name matches a customer.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {nrCfg.mergeRules.map((rule, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <Input
                        className="h-8 flex-1 font-mono text-xs"
                        placeholder="sonyv2"
                        value={rule.from}
                        onChange={(e) => updateMergeRule(i, "from", e.target.value)}
                      />
                      <span className="text-xs text-muted-foreground shrink-0">→</span>
                      <Input
                        className="h-8 flex-1 font-mono text-xs"
                        placeholder="sony"
                        value={rule.to}
                        onChange={(e) => updateMergeRule(i, "to", e.target.value)}
                        list="nr-known-customers"
                      />
                      <button
                        type="button"
                        onClick={() => removeMergeRule(i)}
                        className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                  <datalist id="nr-known-customers">
                    {knownCustomers.map((c) => (
                      <option key={c.name} value={c.name} />
                    ))}
                  </datalist>
                </div>
              )}
            </div>

            {/* 4. Host mappings */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold">
                  Host mappings — shared endpoints segregated by request.headers.host
                </Label>
                <Button size="sm" variant="outline" onClick={addHostMapping} className="h-7 text-[11px] gap-1">
                  <Plus className="h-3 w-3" /> Add mapping
                </Button>
              </div>
              {nrCfg.hostMappings.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">
                  e.g. <code className="rounded bg-muted px-1">rest-prod-sony → Sony</code>. Host tokens are also matched
                  automatically against customer names/aliases; use these for overrides.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {nrCfg.hostMappings.map((h, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <Input
                        className="h-8 flex-1 font-mono text-xs"
                        placeholder="rest-prod-sony"
                        value={h.pattern}
                        onChange={(e) => updateHostMapping(i, "pattern", e.target.value)}
                      />
                      <span className="text-xs text-muted-foreground shrink-0">→</span>
                      <Input
                        className="h-8 flex-1 font-mono text-xs"
                        placeholder="Sony"
                        value={h.customer}
                        onChange={(e) => updateHostMapping(i, "customer", e.target.value)}
                        list="nr-known-customers"
                      />
                      <button
                        type="button"
                        onClick={() => removeHostMapping(i)}
                        className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 5. Ignored tokens */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold">Ignored tokens — never treated as a customer</Label>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {nrCfg.ignoredTokens.map((t) => (
                  <span
                    key={t}
                    className="inline-flex items-center gap-1 rounded-md border bg-muted/50 px-2 py-0.5 font-mono text-[11px]"
                  >
                    {t}
                    <button
                      type="button"
                      onClick={() => removeIgnoredToken(t)}
                      className="cursor-pointer text-muted-foreground hover:text-destructive"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
                <input
                  className="h-7 w-28 rounded-md border bg-background px-2 font-mono text-[11px] outline-none focus:border-primary"
                  placeholder="add token…"
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addIgnoredToken((e.target as HTMLInputElement).value);
                      (e.target as HTMLInputElement).value = "";
                    }
                  }}
                />
              </div>
              <p className="text-[11px] text-muted-foreground">
                URI segments containing dots (e.g. <code>UMServices.woa</code>) and query strings (<code>?</code>) are always
                rejected automatically.
              </p>
            </div>

            <div className="flex items-center gap-2 border-t pt-3">
              <Button size="sm" onClick={saveNrConfig} disabled={nrSaving || !nrCfg.query}>
                {nrSaving ? "Saving…" : "Save configuration"}
              </Button>
              <Button size="sm" variant="outline" onClick={probeCustomers} disabled={nrProbing}>
                {nrProbing ? "Probing New Relic…" : "Preview parsed customers (24h)"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={syncTrafficNow}
                disabled={nrSyncing}
                className="gap-1 border-violet-500/40 text-violet-600 hover:bg-violet-500/10"
                title="Ingest parsed traffic into ClickHouse (feeds API Traffic chart + Unit Economics)"
              >
                {nrSyncing ? "Syncing…" : "Sync traffic to ClickHouse (7d)"}
              </Button>
              {nrSyncState ? (
                <span className="ml-auto text-[11px] font-mono text-muted-foreground">
                  ledger: {nrSyncState.rows.toLocaleString()} rows · {nrSyncState.customers} customers
                </span>
              ) : null}
            </div>

            {/* Probe results */}
            {nrProbe ? (
              <div className="rounded-lg border p-3 space-y-2">
                {nrProbe.error ? (
                  <p className="text-xs text-destructive">{nrProbe.error}</p>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <p className="font-medium">
                        Last {nrProbe.windowHours ?? 24}h —{" "}
                        <span className="font-mono text-emerald-600">
                          {((nrProbe.matchedRequests || 0) / Math.max(1, nrProbe.totalRequests || 1) * 100).toFixed(1)}%
                        </span>{" "}
                        of {(nrProbe.totalRequests || 0).toLocaleString()} requests attributed to{" "}
                        <span className="font-semibold">{nrProbe.customers.length}</span> customers
                      </p>
                      <div className="flex items-center rounded-md border bg-muted/40 p-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setNrProbeTab("matched")}
                          className={cn(
                            "cursor-pointer rounded px-2 py-0.5 font-medium",
                            nrProbeTab === "matched" ? "bg-background shadow-sm font-semibold" : "text-muted-foreground"
                          )}
                        >
                          Matched ({nrProbe.customers.length})
                        </button>
                        <button
                          type="button"
                          onClick={() => setNrProbeTab("ignored")}
                          className={cn(
                            "cursor-pointer rounded px-2 py-0.5 font-medium",
                            nrProbeTab === "ignored" ? "bg-background shadow-sm font-semibold" : "text-muted-foreground"
                          )}
                        >
                          Ignored ({(nrProbe.unmatched || []).length})
                        </button>
                      </div>
                    </div>

                    {nrProbeTab === "matched" ? (
                      <div className="max-h-56 space-y-1 overflow-y-auto">
                        {nrProbe.customers.length === 0 ? (
                          <p className="py-3 text-center text-xs text-muted-foreground">No customers matched.</p>
                        ) : (
                          nrProbe.customers.slice(0, 60).map((c) => {
                            const viaSummary = Object.entries(c.via || {})
                              .map(([k, v]) => `${k}:${v}`)
                              .join(", ");
                            return (
                              <div key={c.customer} className="flex items-center justify-between gap-3 rounded bg-muted/40 px-2 py-1 text-xs">
                                <div className="min-w-0">
                                  <span className="font-semibold">{c.customer}</span>
                                  <span className="ml-2 text-[10px] text-muted-foreground font-mono">{viaSummary}</span>
                                </div>
                                <span className="font-mono text-muted-foreground shrink-0">
                                  {c.min.toLocaleString()} / {c.avg.toLocaleString()} / {c.max.toLocaleString()} rpm · {c.endpoints} ep
                                </span>
                              </div>
                            );
                          })
                        )}
                      </div>
                    ) : (
                      <div className="max-h-56 space-y-1 overflow-y-auto">
                        {(nrProbe.unmatched || []).length === 0 ? (
                          <p className="py-3 text-center text-xs text-muted-foreground">
                            Nothing ignored — every request was attributed.
                          </p>
                        ) : (
                          (nrProbe.unmatched || []).slice(0, 50).map((u, i) => (
                            <div key={i} className="rounded border bg-background px-2 py-1.5 text-[11px]">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-mono text-foreground truncate max-w-[45%]" title={u.uri}>
                                  {u.uri}
                                </span>
                                <span className="font-mono text-muted-foreground truncate max-w-[25%]" title={u.host}>
                                  {u.host || "—"}
                                </span>
                                <Badge variant="destructive" className="text-[10px] shrink-0 font-mono">
                                  {u.reason}
                                </Badge>
                                <span className="font-mono text-muted-foreground shrink-0">
                                  {u.count.toLocaleString()} req
                                </span>
                                {u.host ? (
                                  <button
                                    type="button"
                                    onClick={() => suggestHostMapping(u.host)}
                                    className="cursor-pointer shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary hover:bg-primary hover:text-primary-foreground"
                                    title="Create a host mapping for this host"
                                  >
                                    + host rule
                                  </button>
                                ) : null}
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
