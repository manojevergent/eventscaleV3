"use client";

import React, { useEffect, useState, useMemo, useRef } from "react";
import Link from "next/link";
import {
  CalendarRange, CalendarDays, Clock3, Zap, RefreshCw, ChevronRight, ChevronDown,
  Wand2, Bookmark, Columns3, Keyboard, Upload, FileSpreadsheet, Table2, AlertTriangle,
  Layers, Server, Info, X,
} from "lucide-react";
import { DateTimeRangePicker } from "@/components/date-time-range-picker";
import { IncrementalCostInfoButton } from "@/components/incremental-cost-info";
import { PlannedEventInsightsPanel, type EventInsightData } from "@/components/planned-event-insights";
import { PlannedEventsCalendarView } from "@/components/planned-events-calendar-view";
import { TrafficSplitPanel } from "@/components/traffic-split-panel";
import { AwsServiceIcon, AwsServiceLabel, resolveAwsService } from "@/components/aws-service-icon";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LoadingChart } from "@/components/charts";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { fmtCurrency, fmtDate, fmtDateTime, fmtHourly } from "@/lib/format";
import { useSelectedAccount } from "@/lib/use-account";
import type { NonEventCostResult } from "@/lib/non-event-cost";
import type { EventTrafficSplit } from "@/lib/traffic-split";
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
  customerId?: string;
  customerSource?: string;
  expectedTraffic: number;
  expectedImpact: number;
  preBufferHours: number;
  postBufferHours: number;
  manualBaselineDailyUsd?: number | null;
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
  windowHours?: number;
  /** Measured window total — ties to the Cost Explorer default view. */
  totalCostUsd: number;
  incrementalCostUsd?: number;
  baselineCostUsd?: number;
  baselineCoveredCostUsd?: number;
  unusedBaselineUsd?: number;
  hourlyBaselineUsd?: number;
  baselineIsManual?: boolean;
  hourlyScaledUsd?: number;
  hourlyIncrementalUsd?: number;
  hourlyMeanUsd?: number;
  baselineInstances?: number;
  scaledInstances?: number;
  incrementalInstances?: number;
  ratePerInstanceUsd?: number;
  mapped?: boolean;
  mappedAssetsCount?: number;
  monthlyFleetSpend?: number;
  monthHours?: number;
  completed?: boolean;
  costSource?: "ledger-measured" | "no-ledger" | "unmapped" | "fleet-estimated";
  servicesBreakdown: Array<{
    service: string;
    costUsd: number;
    sharePct: number;
    monthlyUsd?: number;
    hourlyUsd?: number;
    windowUsd?: number;
    assetCount?: number;
  }>;
  mappedAssets?: Array<{
    name: string;
    resourceId: string;
    service: string;
    region: string;
    resourceType: string;
    spend: number;
    hourlyUsd?: number;
    windowUsd?: number;
  }>;
  // Compatibility aliases used by the insight/forecast panel.
  actualCostUsd?: number;
  dailyAvgUsd?: number;
  manualBaselineDailyUsd?: number | null;
  manualBaselineApplied?: boolean;
  hourly?: Array<{ hour: string; cost: number }>;
  hoursWithData?: number;
  coveragePct?: number;
  wasScaled?: boolean;
  hasData?: boolean;
  hasAssets?: boolean;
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
}

interface CustomerProbe {
  customer: string;
  min: number;
  avg: number;
  max: number;
  endpoints: number;
}

interface CalendarSyncStatusView {
  lastCalendarSync: string | null;
  lastCostDataAt: string | null;
  hoursSinceCostData: number | null;
  costFreshness: "fresh" | "stale" | "no-data";
  eventCount: number;
  ignoredCount: number;
  manualOverrideCount: number;
  generatedAt: string;
}

interface EventWarningView {
  overlaps: Array<{ id: string; summary: string; startsAt: string; endsAt: string }>;
  duplicateOf?: string;
  isDuplicate: boolean;
}

interface CustomerSuggestionView {
  eventId: string;
  customerId: string;
  customerName: string;
  confidence: number;
  reason: string;
  source: "rule" | "match" | "fuzzy";
}

interface SavedView {
  id: string;
  name: string;
  tab: "scheduled" | "upcoming" | "active" | "past";
  selectedCustomer: string;
  rangeFrom: string | null;
  rangeTo: string | null;
  zeroCostOnly: boolean;
  costOp: string;
  costValue: string;
}

export default function PlannedEventsPage() {
  const { accountId: selectedAccountId, accounts: providerAccounts } = useSelectedAccount();
  const [events, setEvents] = useState<PlannedEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncingAwsCosts, setSyncingAwsCosts] = useState(false);
  const [tab, setTab] = useState<"scheduled" | "upcoming" | "active" | "past">("past");
  const [selectedCustomer, setSelectedCustomer] = useState<string>("all");
  const [zeroCostOnly, setZeroCostOnly] = useState(true);
  const [rangeFrom, setRangeFrom] = useState<Date | null>(null);
  const [rangeTo, setRangeTo] = useState<Date | null>(null);
  type CostOp = "any" | ">" | ">=" | "<" | "<=" | "=";
  const [costOp, setCostOp] = useState<CostOp>("any");
  const [costValue, setCostValue] = useState("");
  const [searchText, setSearchText] = useState("");
  const batchInFlightRef = useRef(false);
  const [expandedEventId, setExpandedEventId] = useState<string | null>(null);
  const [analysisMap, setAnalysisMap] = useState<Record<string, EventCostAnalysis>>({});
  const [analyzingId, setAnalyzingId] = useState<string | null>(null);
  const [trafficByEvent, setTrafficByEvent] = useState<Record<string, EventTrafficSplit | null>>({});
  const [trafficLoading, setTrafficLoading] = useState<Record<string, boolean>>({});
  const [trafficErrors, setTrafficErrors] = useState<Record<string, string | null>>({});
  const [nonEventCost, setNonEventCost] = useState<NonEventCostResult | null>(null);
  const [nonEventLoading, setNonEventLoading] = useState(false);
  const [nonEventError, setNonEventError] = useState<string | null>(null);
  const [eventsTick, setEventsTick] = useState(0);
  const [batchComputing, setBatchComputing] = useState(false);
  // Per-event buffers being edited (staged until Apply; persisted via PATCH).
  const [bufferDrafts, setBufferDrafts] = useState<Record<string, { pre: number; post: number }>>({});
  const [savingBuffers, setSavingBuffers] = useState<string | null>(null);
  const [customerList, setCustomerList] = useState<Array<{ id: string; name: string }>>([]);
  const [rematching, setRematching] = useState(false);
  const [showGroupMapper, setShowGroupMapper] = useState(false);
  const [groupPicks, setGroupPicks] = useState<Record<string, string>>({});
  const [groupSuggestions, setGroupSuggestions] = useState<Record<string, CustomerSuggestionView>>({});
  const [rememberRule, setRememberRule] = useState(true);
  const [linkingGroup, setLinkingGroup] = useState<string | null>(null);
  const [syncStatus, setSyncStatus] = useState<CalendarSyncStatusView | null>(null);
  const [warningsMap, setWarningsMap] = useState<Record<string, EventWarningView>>({});
  const [insightsMap, setInsightsMap] = useState<Record<string, EventInsightData>>({});
  const [insightsLoadingId, setInsightsLoadingId] = useState<string | null>(null);
  const [baselineDrafts, setBaselineDrafts] = useState<Record<string, string>>({});
  const [savingBaseline, setSavingBaseline] = useState<string | null>(null);
  const [approvalSaving, setApprovalSaving] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"table" | "month" | "week">("table");
  const [showDuplicates, setShowDuplicates] = useState(false);
  const [dupDialogOpen, setDupDialogOpen] = useState(false);
  const [dupKeep, setDupKeep] = useState<Record<string, string>>({});
  const [resolvingDuplicates, setResolvingDuplicates] = useState(false);
  const [calendarDate, setCalendarDate] = useState<Date>(() => new Date());
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [visibleColumns, setVisibleColumns] = useState<Record<string, boolean>>({
    time: true, status: true, cost: true, expected: true, peak: true, vsExp: true,
    actual: false, baseline: false, dailyAvg: false, region: false,
  });
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [savedViews, setSavedViews] = useState<SavedView[]>([]);
  const [savedViewId, setSavedViewId] = useState("");
  const [saveViewOpen, setSaveViewOpen] = useState(false);
  const [saveViewName, setSaveViewName] = useState("");
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleForm, setScheduleForm] = useState({
    name: "Planned events export", cadence: "weekly", format: "CSV", recipients: "", period: "30d",
  });
  const [schedulingExport, setSchedulingExport] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importing, setImporting] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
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
  const [nrCfg, setNrCfg] = useState<NrTrafficConfig>({ query: "", customerRegex: "" });
  const [nrSaving, setNrSaving] = useState(false);
  const [nrProbing, setNrProbing] = useState(false);
  const [nrProbe, setNrProbe] = useState<{ customers: CustomerProbe[]; error?: string; windowHours?: number } | null>(null);

  useEffect(() => {
    fetch("/api/newrelic/traffic-config")
      .then((r) => r.json())
      .then((j) => j.config && setNrCfg(j.config))
      .catch(() => {});
  }, []);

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

  async function clearCalendarEvents() {
    if (!window.confirm("Delete all synced calendar events? You can re-sync from Google Calendar afterward.")) return;
    setConnecting(true);
    try {
      const res = await fetch("/api/calendar/events", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "clear" }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.detail || json.error || "Clear failed");
      toast.success("Calendar events cleared", { description: json.detail });
      loadEvents();
    } catch (e: unknown) {
      toast.error("Clear calendar failed", { description: e instanceof Error ? e.message : "Unknown error" });
    } finally {
      setConnecting(false);
    }
  }

  async function loadEvents(fromDate = rangeFrom, toDate = rangeTo) {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (fromDate) params.set("from", fromDate.toISOString());
      if (toDate) {
        // Picker values are minute precision; the API upper bound is exclusive.
        params.set("to", new Date(toDate.getTime() + 60000).toISOString());
      }
      const qs = params.toString();
      const res = await fetch(`/api/calendar/events${qs ? `?${qs}` : ""}`);
      const json = await res.json();
      setEvents(json.events || []);
      setOauth(json.oauth || null);
      if (json.oauth?.connected) loadCalendars();
      if (json.costs) setAnalysisMap(json.costs);
      if (json.status) setSyncStatus(json.status);
      if (json.warnings) setWarningsMap(json.warnings);
      setEventsTick((v) => v + 1);
    } catch {
      setEvents([]);
    } finally {
      setLoading(false);
    }
  }

  async function syncAwsCosts() {
    if (syncingAwsCosts) return;
    setSyncingAwsCosts(true);
    try {
      let awsAccounts = providerAccounts.filter((a) => a.provider === "aws");
      if (!awsAccounts.length) {
        const provRes = await fetch("/api/providers");
        const provJson = await provRes.json().catch(() => ({}));
        awsAccounts = (provJson.accounts || []).filter((a: { provider?: string }) => a.provider === "aws");
      }
      const selected = selectedAccountId ? awsAccounts.filter((a) => a.id === selectedAccountId) : [];
      const targets = selected.length ? selected : awsAccounts;
      if (!targets.length) {
        toast.error("No AWS account configured", {
          description: "Connect an AWS account under Settings → Cloud provider accounts first.",
        });
        return;
      }

      const errors: string[] = [];
      let synced = 0;
      for (const acc of targets) {
        const res = await fetch("/api/scrape", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ accountId: acc.id }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || json.ok === false) {
          errors.push(`${acc.name}: ${json.error || "Sync failed"}`);
          continue;
        }
        if (json.summary?.error) errors.push(`${acc.name}: ${json.summary.error}`);
        else synced += 1;
      }

      // Recompute planned-event costs from the refreshed hourly ledger.
      setAnalysisMap({});
      setExpandedEventId(null);
      await loadEvents();

      if (errors.length && synced === 0) {
        toast.error("AWS cost sync failed", { description: errors[0] });
      } else if (errors.length) {
        toast.warning("AWS sync completed with warnings", { description: errors[0] });
      } else {
        toast.success("AWS cost ledger synced", {
          description: `${synced} AWS account(s) refreshed. Planned event costs are being recomputed.`,
        });
      }
    } catch (err) {
      toast.error("AWS cost sync failed", { description: err instanceof Error ? err.message : "Unknown error" });
    } finally {
      setSyncingAwsCosts(false);
    }
  }

  async function loadCustomers() {
    try {
      const res = await fetch("/api/customers");
      const json = await res.json();
      setCustomerList((json.customers || []).map((c: { id: string; name: string }) => ({ id: c.id, name: c.name })));
    } catch { /* non-fatal */ }
  }

  async function assignCustomer(eventIds: string[], customerId: string) {
    const isIgnore = customerId === "__IGNORE__";
    const c = isIgnore ? { id: "__IGNORE__", name: "__IGNORE__" } : customerList.find((x) => x.id === customerId);
    try {
      const res = await fetch("/api/calendar/events", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          op: "assign",
          eventIds,
          customerId: isIgnore ? "__IGNORE__" : customerId,
          customerName: isIgnore ? "__IGNORE__" : (c?.name || ""),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.error || "Failed to assign customer");
      setEvents((prev) =>
        prev.map((e) => (eventIds.includes(e.id) ? { ...e, customer: c?.name || e.customer, customerId: isIgnore ? "__IGNORE__" : customerId, customerSource: "manual" } : e))
      );
    } catch (err) {
      toast.error("Failed to assign customer", { description: err instanceof Error ? err.message : "Unknown error" });
    }
  }

  async function linkGroup(token: string, eventIds: string[]) {
    const customerId = groupPicks[token];
    if (!customerId) return;
    setLinkingGroup(token);
    try {
      await assignCustomer(eventIds, customerId);
      const customer = customerList.find((c) => c.id === customerId);
      if (rememberRule && customer && customerId !== "__IGNORE__") {
        await fetch("/api/calendar/insights", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            op: "rule-save",
            pattern: token,
            matchType: "contains",
            customerId: customer.id,
            customerName: customer.name,
          }),
        }).catch(() => {});
      }
      setGroupPicks((prev) => { const n = { ...prev }; delete n[token]; return n; });
      const label = customerId === "__IGNORE__" ? "Ignored" : (customer?.name ?? customerId);
      toast.success(`Linked ${eventIds.length} events`, { description: `"${token}" → ${label}` });
    } finally {
      setLinkingGroup(null);
    }
  }

  async function rematchAll() {
    setRematching(true);
    try {
      const res = await fetch("/api/calendar/events", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op: "rematch" }),
      });
      const json = await res.json();
      toast.success("Re-match complete", { description: `Matched ${json.matched ?? 0} of ${json.total ?? 0} events` });
      loadEvents();
    } catch {
      toast.error("Re-match failed");
    } finally {
      setRematching(false);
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
    loadCustomers();
    try {
      const cols = localStorage.getItem("eventscale.planned.columns");
      if (cols) setVisibleColumns(JSON.parse(cols));
      const views = localStorage.getItem("eventscale.planned.views");
      if (views) setSavedViews(JSON.parse(views));
    } catch { /* ignore corrupt localStorage */ }
  }, []);

  useEffect(() => {
    loadEvents(rangeFrom, rangeTo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rangeFrom, rangeTo]);

  useEffect(() => {
    let cancelled = false;
    const now = new Date();
    const to = rangeTo ?? now;
    const from = rangeFrom ?? new Date(to.getTime() - 180 * 86400000);
    if (to.getTime() <= from.getTime()) return;
    setNonEventLoading(true);
    setNonEventError(null);
    const params = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
    fetch(`/api/calendar/non-event-cost?${params.toString()}`)
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.ok) throw new Error(json.error || "Failed to load non-event cost");
        return json as NonEventCostResult;
      })
      .then((data) => {
        if (!cancelled) setNonEventCost(data);
      })
      .catch((err) => {
        if (!cancelled) {
          setNonEventError(err instanceof Error ? err.message : String(err));
          setNonEventCost(null);
        }
      })
      .finally(() => {
        if (!cancelled) setNonEventLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [rangeFrom, rangeTo, eventsTick]);

  useEffect(() => {
    try { localStorage.setItem("eventscale.planned.columns", JSON.stringify(visibleColumns)); } catch { /* ignore */ }
  }, [visibleColumns]);

  useEffect(() => {
    try { localStorage.setItem("eventscale.planned.views", JSON.stringify(savedViews)); } catch { /* ignore */ }
  }, [savedViews]);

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

  const [chipsExpanded, setChipsExpanded] = useState(false);
  const CHIP_LIMIT = 15;

  // Build merged customer chips: real customers first (by customerId), then raw names.
  const customerChips = useMemo(() => {
    const counts: Record<string, { label: string; count: number; key: string }> = {};
    for (const e of events) {
      if (e.customerId === "__IGNORE__" || e.customer === "__IGNORE__") continue;
      // If event has a real customer assigned, group by that customer's name (case-insensitive)
      const realName = e.customerId
        ? (customerList.find(c => c.id === e.customerId)?.name ?? e.customer)
        : e.customer;
      const key = realName.toLowerCase();
      if (!counts[key]) counts[key] = { label: realName, count: 0, key };
      counts[key].count++;
    }
    return Object.values(counts).sort((a, b) => b.count - a.count);
  }, [events, customerList]);

  const visibleChips = chipsExpanded ? customerChips : customerChips.slice(0, CHIP_LIMIT);

  // Extract a short customer token from an event summary for group mapping.
  // Strips broadcast prefix codes (NV, IN, IR, TY…) then takes the first 1-2 words.
  function extractGroupToken(summary: string): string {
    const stripped = summary.replace(/^[A-Z]{1,3}[:\-\s]+/, "").replace(/[^\w\s]/g, " ").trim();
    const words = stripped.split(/\s+/).filter((w) => w.length >= 2);
    return words[0] || summary.slice(0, 20);
  }

  const eventGroups = useMemo(() => {
    const groups: Record<string, { ids: string[]; sample: string; sampleId: string; customer: string }> = {};
    for (const e of events) {
      if (e.customerId === "__IGNORE__" || e.customer === "__IGNORE__") continue; // ignored events stay excluded
      if (e.customerId) continue; // already manually assigned
      const token = extractGroupToken(e.summary);
      if (!groups[token]) groups[token] = { ids: [], sample: e.summary, sampleId: e.id, customer: e.customer };
      groups[token].ids.push(e.id);
    }
    return Object.entries(groups)
      .sort((a, b) => b[1].ids.length - a[1].ids.length)
      .map(([token, g]) => ({ token, ...g }));
  }, [events]);

  useEffect(() => {
    if (!eventGroups.length) return;
    const sampleIds = eventGroups.slice(0, 40).map((g) => g.sampleId);
    let cancelled = false;
    fetch("/api/calendar/insights", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ op: "suggestions", eventIds: sampleIds }),
    })
      .then((r) => r.json())
      .then((json) => {
        if (cancelled || !json.ok) return;
        const byEventId = json.suggestions as Record<string, CustomerSuggestionView>;
        const nextSuggestions: Record<string, CustomerSuggestionView> = {};
        for (const g of eventGroups) {
          const s = byEventId[g.sampleId];
          if (s) nextSuggestions[g.token] = s;
        }
        setGroupSuggestions(nextSuggestions);
        setGroupPicks((prev) => {
          const next = { ...prev };
          for (const g of eventGroups) {
            const s = nextSuggestions[g.token];
            if (!next[g.token] && s && s.confidence >= 45) next[g.token] = s.customerId;
          }
          return next;
        });
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [eventGroups]);

  const duplicateGroups = useMemo(() => {
    const byId = new Map(events.map((e) => [e.id, e]));
    const groups = new Map<string, { canonicalId: string; events: PlannedEvent[] }>();
    for (const ev of events) {
      const w = warningsMap[ev.id];
      if (!w?.duplicateOf) continue;
      const key = w.duplicateOf;
      if (!groups.has(key)) {
        const canonical = byId.get(key);
        groups.set(key, { canonicalId: key, events: canonical ? [canonical] : [] });
      }
      groups.get(key)!.events.push(ev);
    }
    return Array.from(groups.values())
      .filter((g) => g.events.length > 1)
      .map((g) => {
        const starts = g.events.map((e) => new Date(e.startsAt).getTime());
        const ends = g.events.map((e) => new Date(e.endsAt).getTime());
        const sameTime =
          Math.max(...starts) - Math.min(...starts) <= 15 * 60000 &&
          Math.max(...ends) - Math.min(...ends) <= 15 * 60000;
        const durations = Array.from(
          new Set(
            g.events.map((e) =>
              Math.round((new Date(e.endsAt).getTime() - new Date(e.startsAt).getTime()) / 60000)
            )
          )
        ).sort((a, b) => a - b);
        return { ...g, isExact: sameTime, durations };
      });
  }, [events, warningsMap]);
  const duplicateCount = useMemo(
    () => events.filter((e) => warningsMap[e.id]?.isDuplicate).length,
    [events, warningsMap]
  );

  // Customer / tab / ignore filter (date range is applied server-side).
  const visibleEvents = useMemo(() => {
    return events.filter((e) => {
      // Always hide ignored events
      if (e.customerId === "__IGNORE__" || e.customer === "__IGNORE__") return false;
      if (!showDuplicates && warningsMap[e.id]?.isDuplicate) return false;
      if (selectedCustomer !== "all") {
        const realName = e.customerId
          ? (customerList.find(c => c.id === e.customerId)?.name ?? e.customer)
          : e.customer;
        if (realName.toLowerCase() !== selectedCustomer) return false;
      }
      if (searchText.trim()) {
        const needle = searchText.trim().toLowerCase();
        if (!`${e.summary} ${e.customer} ${e.region} ${e.description}`.toLowerCase().includes(needle)) return false;
      }
      if (tab === "scheduled" || tab === "upcoming") return e.status === "upcoming";
      if (tab === "active") return e.status === "active";
      if (tab === "past") return e.status === "past";
      return true;
    });
  }, [events, tab, selectedCustomer, customerList, searchText, showDuplicates, warningsMap]);

  const filteredEvents = useMemo(() => {
    const threshold = costValue.trim() === "" ? null : Number(costValue);
    const hasCostComparison = costOp !== "any" && threshold !== null && Number.isFinite(threshold);
    return visibleEvents.filter((e) => {
      const analyzed = analysisMap[e.id];
      const cost = analyzed ? eventFilterCost(analyzed) : e.windowCostUsd;
      if (zeroCostOnly && tab === "past") {
        if (cost === undefined) return false;
        if (!(cost > 0)) return false;
      }
      if (hasCostComparison) {
        if (cost === undefined) return false;
        switch (costOp) {
          case ">": if (!(cost > threshold!)) return false; break;
          case ">=": if (!(cost >= threshold!)) return false; break;
          case "<": if (!(cost < threshold!)) return false; break;
          case "<=": if (!(cost <= threshold!)) return false; break;
          case "=": if (Math.abs(cost - threshold!) > 0.005) return false; break;
          default: break;
        }
      }
      return true;
    });
  }, [visibleEvents, zeroCostOnly, tab, costOp, costValue, analysisMap]);

  useEffect(() => {
    setPage(1);
  }, [tab, selectedCustomer, rangeFrom, rangeTo, zeroCostOnly, costOp, costValue, pageSize, searchText]);

  const totalPages = Math.max(1, Math.ceil(filteredEvents.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pagedEvents = filteredEvents.slice((safePage - 1) * pageSize, safePage * pageSize);
  const uniqueWarningIds = useMemo(() => {
    const set = new Set<string>();
    for (const [id, w] of Object.entries(warningsMap)) {
      if (w.isDuplicate || w.overlaps.length > 0) set.add(id);
    }
    return set;
  }, [warningsMap]);
  const visibleColumnCount =
    2 +
    ["time", "status", "region", "cost", "actual", "baseline", "dailyAvg", "expected", "peak", "vsExp"]
      .filter((k) => visibleColumns[k]).length;
  const calendarCostMap = useMemo(
    () => Object.fromEntries(Object.entries(analysisMap).map(([id, a]) => [id, { totalCostUsd: eventFilterCost(a) }])),
    [analysisMap]
  );
  const nonEventRows = useMemo(() => {
    const list = nonEventCost?.customers || [];
    if (selectedCustomer === "all") return list;
    return list.filter((c) => c.customer.toLowerCase() === selectedCustomer.toLowerCase());
  }, [nonEventCost, selectedCustomer]);
  const nonEventIncrementalTotal = useMemo(
    () => nonEventRows.reduce((sum, c) => sum + c.nonEventIncrementalCostUsd, 0),
    [nonEventRows]
  );

  // Batch-compute costs for all visible past events (one query per customer group, not per event).
  // Runs in chunks so date ranges with many events still get cost data for filtering/export.
  async function batchComputeVisible(eventList: PlannedEvent[]) {
    if (batchInFlightRef.current) return;
    const targets = eventList.filter(e => e.status === "past" && e.customer && e.customer !== "Unmapped" && e.customer !== "__IGNORE__" && !analysisMap[e.id]);
    if (!targets.length) return;
    batchInFlightRef.current = true;
    setBatchComputing(true);
    try {
      const CHUNK = 500;
      for (let i = 0; i < targets.length; i += CHUNK) {
        const chunk = targets.slice(i, i + CHUNK);
        const res = await fetch("/api/calendar/events", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ op: "batch-costs", eventIds: chunk.map(e => e.id) }),
        });
        const json = await res.json();
        if (!json.ok || !json.costs) continue;
        const eventById = Object.fromEntries(chunk.map(e => [e.id, e]));
        const returned = json.costs as Record<string, EventCostAnalysis>;
        setAnalysisMap(prev => {
          const next = { ...prev };
          const emptyEntry = (id: string): EventCostAnalysis => {
            const ev = eventById[id];
            const exp = ev?.expectedTraffic ?? 0;
            const wh = ev
              ? Math.max(1, (new Date(ev.endsAt).getTime() - new Date(ev.startsAt).getTime()) / 3600000 + (ev.preBufferHours ?? 2) + (ev.postBufferHours ?? 1))
              : 1;
            return {
              eventId: id, customer: ev?.customer ?? "", eventSummary: ev?.summary ?? "", windowStart: "", windowEnd: "",
              preBufferHours: ev?.preBufferHours ?? 2, postBufferHours: ev?.postBufferHours ?? 1,
              totalCostUsd: 0, incrementalCostUsd: 0, baselineCostUsd: 0, baselineCoveredCostUsd: 0, unusedBaselineUsd: 0, hourlyBaselineUsd: 0,
              hourlyScaledUsd: 0, hourlyIncrementalUsd: 0, hourlyMeanUsd: 0,
              baselineInstances: 0, scaledInstances: 0, incrementalInstances: 0, ratePerInstanceUsd: 0,
              mapped: !!ev?.customer && ev.customer !== "Unmapped", mappedAssetsCount: 0, monthlyFleetSpend: 0,
              monthHours: 0, windowHours: wh, completed: true, costSource: "no-ledger",
              servicesBreakdown: [], mappedAssets: [], trafficSource: "estimated",
              trafficStats: { expected: exp, min: Math.round(exp * 0.6), avg: Math.round(exp * 0.85), maxPeak: Math.round(exp * 1.1), vsExpectedPct: 0, avgResponseMs: 0, peakP95Ms: 0, peakP99Ms: 0 },
            };
          };
          for (const [id, c] of Object.entries(returned)) {
            if (!next[id]) {
              const ev = eventById[id];
              next[id] = {
                ...c,
                eventId: id,
                customer: c.customer || ev?.customer || "",
                eventSummary: c.eventSummary || ev?.summary || "",
              };
            }
          }
          // Events the batch couldn't resolve still get an entry so the auto-compute
          // effect doesn't retry them forever.
          for (const ev of chunk) {
            if (!next[ev.id]) next[ev.id] = emptyEntry(ev.id);
          }
          return next;
        });
      }
    } catch { /* non-fatal */ } finally {
      batchInFlightRef.current = false;
      setBatchComputing(false);
    }
  }

  async function runAnalysis(ev: PlannedEvent, pre: number, post: number) {
    setAnalyzingId(ev.id);
    try {
      const res = await fetch(`/api/calendar/event-cost?eventId=${ev.id}&preBuffer=${pre}&postBuffer=${post}`);
      const json = await res.json();
      if (json.ok) {
        setAnalysisMap((prev) => ({ ...prev, [ev.id]: json.analysis }));
      }
      return json.ok ? (json.analysis as EventCostAnalysis) : null;
    } catch (err) {
      console.error(err);
      return null;
    } finally {
      setAnalyzingId(null);
    }
  }

  async function loadInsights(ev: PlannedEvent, pre: number, post: number) {
    setInsightsLoadingId(ev.id);
    try {
      const res = await fetch(`/api/calendar/insights?op=event&eventId=${encodeURIComponent(ev.id)}&preBuffer=${pre}&postBuffer=${post}`);
      const json = await res.json();
      if (json.ok && json.insights) {
        setInsightsMap((prev) => ({ ...prev, [ev.id]: json.insights as EventInsightData }));
        setBaselineDrafts((prev) => {
          if (prev[ev.id] !== undefined) return prev;
          const manual = ev.manualBaselineDailyUsd;
          return { ...prev, [ev.id]: manual != null ? String(manual) : "" };
        });
      }
    } catch (err) {
      console.error(err);
    } finally {
      setInsightsLoadingId(null);
    }
  }

  async function loadTrafficSplit(ev: PlannedEvent, pre = ev.preBufferHours ?? 2, post = ev.postBufferHours ?? 1) {
    const startMs = new Date(ev.startsAt).getTime() - pre * 3600000;
    const endMs = new Date(ev.endsAt).getTime() + post * 3600000;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return;
    const params = new URLSearchParams({
      start: new Date(startMs).toISOString(),
      end: new Date(endMs).toISOString(),
    });
    if (ev.customer && ev.customer !== "Unmapped" && ev.customer !== "__IGNORE__") {
      params.set("customer", ev.customer);
    }
    setTrafficLoading((prev) => ({ ...prev, [ev.id]: true }));
    setTrafficErrors((prev) => ({ ...prev, [ev.id]: null }));
    try {
      const res = await fetch(`/api/events/traffic-split?${params.toString()}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.error || "Failed to load API traffic split");
      setTrafficByEvent((prev) => ({ ...prev, [ev.id]: json.split as EventTrafficSplit }));
    } catch (err) {
      setTrafficErrors((prev) => ({ ...prev, [ev.id]: err instanceof Error ? err.message : String(err) }));
    } finally {
      setTrafficLoading((prev) => ({ ...prev, [ev.id]: false }));
    }
  }

  async function openEventDetails(ev: PlannedEvent, pre = ev.preBufferHours ?? 2, post = ev.postBufferHours ?? 1) {
    setExpandedEventId(ev.id);
    setBufferDrafts((prev) => ({ ...prev, [ev.id]: { pre, post } }));
    void loadTrafficSplit(ev, pre, post);
    if (!analysisMap[ev.id] || !analysisMap[ev.id].servicesBreakdown?.length) {
      await runAnalysis(ev, pre, post);
    }
    await loadInsights(ev, pre, post);
  }

  async function toggleExpand(ev: PlannedEvent) {
    if (expandedEventId === ev.id) {
      setExpandedEventId(null);
      return;
    }
    await openEventDetails(ev);
  }

  async function saveBaseline(ev: PlannedEvent, override?: number | null) {
    const raw = String(
      override !== undefined
        ? override ?? ""
        : baselineDrafts[ev.id] ?? (ev.manualBaselineDailyUsd != null ? ev.manualBaselineDailyUsd : "")
    ).trim();
    const value = raw === "" ? null : Number(raw);
    if (value != null && (!Number.isFinite(value) || value < 0)) {
      toast.error("Invalid baseline", { description: "Enter a non-negative daily USD amount or leave blank for auto." });
      return;
    }
    setSavingBaseline(ev.id);
    try {
      const res = await fetch("/api/calendar/events", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventId: ev.id, manualBaselineDailyUsd: value }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Failed to save baseline");
      setEvents((prev) => prev.map((x) => (x.id === ev.id ? { ...x, manualBaselineDailyUsd: value } : x)));
      setBaselineDrafts((prev) => ({ ...prev, [ev.id]: value == null ? "" : String(value) }));
      toast.success(value == null ? "Baseline reset to auto 14-day median" : "Manual baseline saved", {
        description: value == null ? undefined : `$${value.toFixed(2)}/day`,
      });
      await runAnalysis(ev, ev.preBufferHours ?? 2, ev.postBufferHours ?? 1);
      await loadInsights(ev, ev.preBufferHours ?? 2, ev.postBufferHours ?? 1);
    } catch (err) {
      toast.error("Failed to save baseline", { description: err instanceof Error ? err.message : "Unknown error" });
    } finally {
      setSavingBaseline(null);
    }
  }

  async function setApproval(ev: PlannedEvent, status: "pending" | "approved" | "rejected", note: string) {
    setApprovalSaving(ev.id);
    try {
      const insight = insightsMap[ev.id];
      const an = analysisMap[ev.id];
      const estimatedCost = insight?.forecast.estimatedIncrementalCost ?? (an ? eventFilterCost(an) : 0);
      const res = await fetch("/api/calendar/insights", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          op: "approval",
          eventId: ev.id,
          status,
          estimatedCost,
          approvedCost: status === "approved" ? estimatedCost : 0,
          note,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Approval update failed");
      setInsightsMap((prev) => {
        const existing = prev[ev.id];
        return existing ? { ...prev, [ev.id]: { ...existing, approval: json.approval } } : prev;
      });
      toast.success(`Approval marked ${status}`);
    } catch (err) {
      toast.error("Approval update failed", { description: err instanceof Error ? err.message : "Unknown error" });
    } finally {
      setApprovalSaving(null);
    }
  }

  async function recalculateEvent(ev: PlannedEvent) {
    void loadTrafficSplit(ev, ev.preBufferHours ?? 2, ev.postBufferHours ?? 1);
    await runAnalysis(ev, ev.preBufferHours ?? 2, ev.postBufferHours ?? 1);
    await loadInsights(ev, ev.preBufferHours ?? 2, ev.postBufferHours ?? 1);
    toast.success("Event cost recalculated");
  }

  function debriefText(ev: PlannedEvent): string {
    const insight = insightsMap[ev.id];
    if (!insight) return "";
    return [
      `EventScale debrief — ${insight.debrief.headline}`,
      "",
      ...insight.debrief.summary.map((line) => `- ${line}`),
      "",
      `Recommendation: ${insight.debrief.recommendation}`,
      "",
      "Why:",
      ...insight.anomalyExplanation.map((line) => `- ${line}`),
    ].join("\n");
  }

  async function copyDebrief(ev: PlannedEvent) {
    const text = debriefText(ev);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Debrief copied to clipboard");
    } catch {
      toast.error("Clipboard unavailable");
    }
  }

  function downloadDebrief(ev: PlannedEvent) {
    const text = debriefText(ev);
    if (!text) return;
    const blob = new Blob([text], { type: "text/plain;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `event-debrief-${ev.id}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function applyAllSuggestions() {
    const items = eventGroups
      .map((g) => ({ g, customerId: groupPicks[g.token] || groupSuggestions[g.token]?.customerId || "" }))
      .filter((x) => x.customerId && x.customerId !== "__IGNORE__");
    if (!items.length) return;
    for (const { g, customerId } of items) await assignCustomer(g.ids, customerId);
    toast.success(`Applied ${items.length} group suggestion(s)`);
  }

  async function openCalendarEvent(ev: { id: string }) {
    const full = events.find((e) => e.id === ev.id);
    if (!full) return;
    setViewMode("table");
    const idx = filteredEvents.findIndex((e) => e.id === full.id);
    if (idx >= 0) setPage(Math.floor(idx / pageSize) + 1);
    await openEventDetails(full);
  }

  function saveCurrentView() {
    const name = saveViewName.trim() || `View ${savedViews.length + 1}`;
    const view: SavedView = {
      id: "view_" + Date.now().toString(36),
      name,
      tab,
      selectedCustomer,
      rangeFrom: rangeFrom ? rangeFrom.toISOString() : null,
      rangeTo: rangeTo ? rangeTo.toISOString() : null,
      zeroCostOnly,
      costOp,
      costValue,
    };
    setSavedViews((prev) => [...prev.filter((v) => v.name !== name), view]);
    setSavedViewId(view.id);
    setSaveViewOpen(false);
    setSaveViewName("");
    toast.success("View saved", { description: name });
  }

  function applySavedView(id: string) {
    setSavedViewId(id);
    const v = savedViews.find((x) => x.id === id);
    if (!v) return;
    setTab(v.tab);
    setSelectedCustomer(v.selectedCustomer);
    setZeroCostOnly(v.zeroCostOnly);
    setCostOp(v.costOp as CostOp);
    setCostValue(v.costValue);
    setRangeFrom(v.rangeFrom ? new Date(v.rangeFrom) : null);
    setRangeTo(v.rangeTo ? new Date(v.rangeTo) : null);
    toast.success("Saved view applied", { description: v.name });
  }

  function deleteSavedView() {
    if (!savedViewId) return;
    const v = savedViews.find((x) => x.id === savedViewId);
    setSavedViews((prev) => prev.filter((x) => x.id !== savedViewId));
    setSavedViewId("");
    if (v) toast.success("View deleted", { description: v.name });
  }

  function openDuplicateDialog() {
    const initial: Record<string, string> = {};
    for (const g of duplicateGroups) initial[g.canonicalId] = g.canonicalId;
    setDupKeep(initial);
    setDupDialogOpen(true);
  }

  async function resolveDuplicates(keepMap?: Record<string, string>) {
    setResolvingDuplicates(true);
    try {
      const effectiveKeep = keepMap ?? dupKeep;
      const keepIds = Object.values(effectiveKeep).filter(Boolean);
      if (!keepIds.length) return;
      const res = await fetch("/api/calendar/events", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op: "resolve-duplicates", keepIds }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Failed to resolve duplicates");
      toast.success(`Ignored ${json.ignored ?? 0} duplicate event(s)`, {
        description: `Kept ${keepIds.length} canonical event(s). They will stay hidden across syncs.`,
      });
      if (!keepMap) setDupDialogOpen(false);
      await loadEvents();
    } catch (err) {
      toast.error("Failed to resolve duplicates", { description: err instanceof Error ? err.message : "Unknown error" });
    } finally {
      setResolvingDuplicates(false);
    }
  }

  async function submitScheduleExport() {
    setSchedulingExport(true);
    try {
      const recipients = scheduleForm.recipients.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);
      const res = await fetch("/api/calendar/insights", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op: "schedule-export", ...scheduleForm, recipients }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Failed to schedule export");
      toast.success("Export scheduled", { description: `${scheduleForm.cadence} · ${scheduleForm.format}` });
      setScheduleOpen(false);
    } catch (err) {
      toast.error("Failed to schedule export", { description: err instanceof Error ? err.message : "Unknown error" });
    } finally {
      setSchedulingExport(false);
    }
  }

  async function submitImportAssignments() {
    if (!importText.trim()) return;
    setImporting(true);
    try {
      const res = await fetch("/api/calendar/insights", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op: "import-assignments", raw: importText }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Import failed");
      toast.success("Assignments imported", { description: json.detail || `${json.assigned ?? 0} assigned` });
      setImportOpen(false);
      setImportText("");
      await loadEvents();
    } catch (err) {
      toast.error("Import failed", { description: err instanceof Error ? err.message : "Unknown error" });
    } finally {
      setImporting(false);
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "?") { e.preventDefault(); setShortcutsOpen(true); }
      else if (e.key.toLowerCase() === "e") { e.preventDefault(); exportFilteredCsv(); }
      else if (e.key.toLowerCase() === "m") { setViewMode("month"); }
      else if (e.key.toLowerCase() === "w") { setViewMode("week"); }
      else if (e.key.toLowerCase() === "t") { setViewMode("table"); }
      else if (e.key.toLowerCase() === "r") { void loadEvents(); }
      else if (e.key === "/") {
        e.preventDefault();
        const el = document.getElementById("planned-event-search");
        if (el instanceof HTMLInputElement) el.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filteredEvents, analysisMap]);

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
      void loadTrafficSplit(ev, draft.pre, draft.post);
      await runAnalysis(ev, draft.pre, draft.post);
    } catch (e: unknown) {
      toast.error("Failed to save window", { description: e instanceof Error ? e.message : "Unknown error" });
    } finally {
      setSavingBuffers(null);
    }
  }

  // Auto-compute costs for visible past events whenever the visible list changes
  React.useEffect(() => {
    if (tab === "past" && visibleEvents.length > 0) {
      void batchComputeVisible(visibleEvents);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, visibleEvents, analysisMap]);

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
      setNrProbe({ customers: json.customers || [], error: json.error, windowHours: json.windowHours });
    } catch (e: unknown) {
      setNrProbe({ customers: [], error: e instanceof Error ? e.message : "Probe failed" });
    } finally {
      setNrProbing(false);
    }
  }

  function fmtTraffic(n: number) {
    if (n >= 1000000) return (n / 1000000).toFixed(1) + "M";
    if (n >= 1000) return Math.round(n / 1000) + "k";
    return String(n);
  }

  // Cost used for row display / filters / export: measured incremental above
  // baseline for ledger events; fleet estimate for no-ledger windows.
  function eventFilterCost(an: EventCostAnalysis): number {
    if (an.costSource === "ledger-measured") return an.incrementalCostUsd ?? 0;
    if (an.costSource === "fleet-estimated") return an.totalCostUsd ?? 0;
    return an.incrementalCostUsd ?? 0;
  }

  // Event-window total spend normalized to a 24h run-rate, so it compares
  // directly with the baseline daily run-rate (hourlyBaselineUsd × 24).
  function eventDailyCost(ev: PlannedEvent, an: EventCostAnalysis | undefined): number | null {
    if (!an) return null;
    let windowHours = an.windowHours && an.windowHours > 0 ? an.windowHours : 0;
    if (!windowHours) {
      const start = new Date(ev.startsAt).getTime() - (ev.preBufferHours ?? 2) * 3600000;
      const end = new Date(ev.endsAt).getTime() + (ev.postBufferHours ?? 1) * 3600000;
      if (Number.isFinite(start) && Number.isFinite(end) && end > start) windowHours = (end - start) / 3600000;
    }
    if (!windowHours) return null;
    const total = an.totalCostUsd ?? an.actualCostUsd;
    if (total == null) return null;
    return (total * 24) / windowHours;
  }

  function eventBaselineDaily(an: EventCostAnalysis | undefined): number | null {
    if (!an) return null;
    if (an.hourlyBaselineUsd != null) return an.hourlyBaselineUsd * 24;
    return an.dailyAvgUsd ?? null;
  }

  // Actual spend covered by baseline: Σ min(actual hourly cost, baseline/hr).
  // Derivable as window total − incremental when older cached analyses lack the field.
  function eventBaselineCovered(an: EventCostAnalysis | undefined): number | null {
    if (!an) return null;
    if (an.baselineCoveredCostUsd != null) return an.baselineCoveredCostUsd;
    if (an.costSource !== "ledger-measured") return an.costSource === "fleet-estimated" ? an.totalCostUsd ?? null : null;
    if (an.totalCostUsd != null && an.incrementalCostUsd != null) {
      return Math.max(0, an.totalCostUsd - an.incrementalCostUsd);
    }
    return null;
  }

  function eventUnusedBaseline(an: EventCostAnalysis | undefined): number {
    if (!an) return 0;
    if (an.unusedBaselineUsd != null) return an.unusedBaselineUsd;
    return Math.max(0, (an.baselineCostUsd ?? 0) - (eventBaselineCovered(an) ?? 0));
  }

  function exportFilteredCsv() {
    if (!filteredEvents.length) return;
    const csvCell = (value: unknown) => {
      const s = value == null ? "" : String(value);
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const headers = [
      "Customer", "Event", "Start (UTC)", "End (UTC)", "Status", "Region",
      "Expected Traffic", "Peak Traffic", "Incremental Cost USD", "Window Total USD",
      "Event Daily Cost USD", "Baseline-Covered Cost USD", "Unused Baseline Capacity USD",
      "Potential Baseline Cost USD", "Hourly Baseline USD", "Hourly Scaled USD",
      "Baseline Instances", "Scaled Instances", "Mapped Assets", "Monthly Fleet USD", "Cost Source",
    ];
    const rows = filteredEvents.map((e) => {
      const an = analysisMap[e.id];
      const cost = an ? eventFilterCost(an) : e.windowCostUsd;
      const peak = an?.trafficStats ? an.trafficStats.maxPeak : Math.round(e.expectedTraffic * 1.1);
      const dailyCost = eventDailyCost(e, an);
      const baselineCovered = eventBaselineCovered(an);
      return [
        e.customer,
        e.summary,
        e.startsAt,
        e.endsAt,
        e.status,
        e.region,
        e.expectedTraffic,
        peak,
        cost == null ? "" : cost.toFixed(2),
        an?.totalCostUsd != null ? an.totalCostUsd.toFixed(2) : "",
        dailyCost != null ? dailyCost.toFixed(2) : "",
        baselineCovered != null ? baselineCovered.toFixed(2) : "",
        an ? eventUnusedBaseline(an).toFixed(2) : "",
        an?.baselineCostUsd != null ? an.baselineCostUsd.toFixed(2) : "",
        an?.hourlyBaselineUsd != null ? an.hourlyBaselineUsd.toFixed(4) : "",
        an?.hourlyScaledUsd != null ? an.hourlyScaledUsd.toFixed(4) : "",
        an?.baselineInstances != null ? String(an.baselineInstances) : "",
        an?.scaledInstances != null ? String(an.scaledInstances) : "",
        an?.mappedAssetsCount != null ? String(an.mappedAssetsCount) : "",
        an?.monthlyFleetSpend != null ? an.monthlyFleetSpend.toFixed(2) : "",
        an?.costSource ?? "",
      ].map(csvCell).join(",");
    });
    const csv = "\uFEFF" + [headers.join(","), ...rows].join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `eventscale-planned-events-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-6 pb-16">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between -mt-2">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">Evergent — Events & Calendar Cost Sync</h1>
          <p className="text-xs text-muted-foreground">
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
          {events.length > 0 && (
            <Button variant="outline" size="sm" onClick={clearCalendarEvents} disabled={loading || connecting} className="gap-2 text-red-600">
              <X className="h-4 w-4" /> Clear Events
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => (oauth?.connected ? syncGoogle() : loadEvents())} disabled={loading || connecting} className="gap-2">
            <RefreshCw className={`h-4 w-4 ${loading || connecting ? "animate-spin" : ""}`} /> {oauth?.connected ? "Sync Calendar" : "Refresh"}
          </Button>
          <Button variant="outline" size="sm" onClick={rematchAll} disabled={rematching || loading} className="gap-2">
            <Wand2 className="h-4 w-4 text-violet-500" /> {rematching ? "Matching…" : "Re-match all"}
          </Button>
        </div>
      </div>

      {syncStatus && (
        <div
          className={cn(
            "flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border px-3 py-1.5 text-[11px]",
            syncStatus.costFreshness === "stale" ? "border-amber-500/40 bg-amber-500/10" : "bg-card"
          )}
        >
          <span className="flex items-center gap-1.5">
            <Clock3 className="h-3.5 w-3.5 text-primary" />
            Calendar sync: <strong>{syncStatus.lastCalendarSync ? fmtDateTime(syncStatus.lastCalendarSync) : "never"}</strong>
          </span>
          <span className="flex items-center gap-1.5">
            Cost data through: <strong>{syncStatus.lastCostDataAt ? fmtDateTime(syncStatus.lastCostDataAt) : "no data"}</strong>
            {syncStatus.hoursSinceCostData != null && <span className="text-muted-foreground">({syncStatus.hoursSinceCostData}h ago)</span>}
          </span>
          <Badge
            variant={syncStatus.costFreshness === "fresh" ? "outline" : "destructive"}
            className="px-1.5 py-0 text-[9px] uppercase"
          >
            {syncStatus.costFreshness}
          </Badge>
          <span className="text-muted-foreground">
            {syncStatus.eventCount.toLocaleString()} events · {syncStatus.ignoredCount} ignored · {syncStatus.manualOverrideCount} manual overrides
          </span>
          {syncStatus.costFreshness === "stale" && (
            <span className="text-amber-700 dark:text-amber-400">Cost ingestion may be lagging — event costs can be incomplete.</span>
          )}
        </div>
      )}

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardContent className="flex items-center justify-between gap-2 px-3 py-2">
            <div className="min-w-0">
              <p className="text-[11px] text-muted-foreground">Google Calendar</p>
              <p className="truncate text-xs font-semibold">{oauth?.connected ? oauth.calendarName || "Not selected" : "Not connected"}</p>
              {oauth?.connected && oauth.email && <p className="truncate text-[10px] text-muted-foreground">{oauth.email}</p>}
            </div>
            {oauth?.connected && (
              <select
                className="shrink-0 max-w-[120px] rounded border border-input bg-background px-1.5 py-0.5 text-[10px] text-foreground"
                value={oauth.calendarId || ""}
                disabled={selectingCal}
                onChange={(e) => selectCalendar(e.target.value)}
              >
                {calendars.length === 0 && <option value="">Loading…</option>}
                {calendars.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardContent className="flex items-center gap-3 px-3 py-2">
            <div>
              <p className="text-[11px] text-muted-foreground">Mapped events</p>
              <p className="text-xs font-semibold">{events.filter((e) => e.customer && e.customer !== "Unmapped").length} / {events.length}</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="flex items-center gap-3 px-3 py-2">
            <div>
              <p className="text-[11px] text-muted-foreground">Unmapped</p>
              <p className="text-xs font-semibold">{events.filter((e) => !e.customer || e.customer === "Unmapped").length}</p>
              <Link href="/dashboard/assets-mapping" className="text-[10px] text-primary hover:underline">Assets mapping →</Link>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="flex items-center gap-3 px-3 py-2">
            <div>
              <p className="text-[11px] text-muted-foreground">Incremental event cost (view)</p>
              <p className="text-xs font-semibold font-mono text-emerald-600">
                {fmtCurrency(filteredEvents.reduce((s, e) => s + (analysisMap[e.id] ? eventFilterCost(analysisMap[e.id]) : e.windowCostUsd ?? 0), 0))}
              </p>
            </div>
          </CardContent>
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
        {visibleChips.map(({ label, count, key }) => (
          <button
            key={key}
            onClick={() => setSelectedCustomer(selectedCustomer === key ? "all" : key)}
            className={cn("cursor-pointer rounded-md px-3 py-1 text-xs font-medium transition-colors", selectedCustomer === key ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-muted/70")}
          >
            {label} ({count})
          </button>
        ))}
        {customerChips.length > CHIP_LIMIT && (
          <button
            type="button"
            onClick={() => setChipsExpanded(v => !v)}
            className="rounded-md px-3 py-1 text-xs font-medium text-primary hover:underline"
          >
            {chipsExpanded ? "Show less" : `+${customerChips.length - CHIP_LIMIT} more`}
          </button>
        )}
      </div>

      {/* Date range + incremental cost filters + export */}
      <div className="rounded-md border bg-card px-3 py-2 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <DateTimeRangePicker
            from={rangeFrom}
            to={rangeTo}
            onChange={(from, to) => {
              setRangeFrom(from);
              setRangeTo(to);
            }}
          />
          <span className="mx-1 hidden h-4 w-px bg-border sm:block" />
          <Input
            id="planned-event-search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="Search event / customer / region  (/)"
            className="h-7 w-52 text-xs"
            aria-label="Search events"
          />
          <span className="mx-1 hidden h-4 w-px bg-border sm:block" />
          <span className="text-xs font-medium">Incremental cost</span>
          <select
            value={costOp}
            onChange={(e) => setCostOp(e.target.value as CostOp)}
            className="h-7 rounded border border-input bg-background px-1.5 text-xs text-foreground"
            aria-label="Cost comparison operator"
          >
            <option value="any">Any</option>
            <option value=">">&gt;</option>
            <option value=">=">&gt;=</option>
            <option value="<">&lt;</option>
            <option value="<=">&lt;=</option>
            <option value="=">=</option>
          </select>
          <Input
            type="number"
            step="0.01"
            inputMode="decimal"
            placeholder="0.00"
            value={costValue}
            disabled={costOp === "any"}
            onChange={(e) => setCostValue(e.target.value)}
            className="h-7 w-24 text-xs"
            aria-label="Cost filter amount in USD"
          />
          <span className="text-[11px] text-muted-foreground">USD · {filteredEvents.length} shown</span>
          {duplicateCount > 0 && (
            <span className="flex items-center gap-1 rounded border border-red-500/40 bg-red-500/10 px-1.5 py-0.5 text-[10px] text-red-600 dark:text-red-400">
              <AlertTriangle className="h-3 w-3" /> {duplicateCount} duplicate{duplicateCount === 1 ? "" : "s"}
            </span>
          )}
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void syncAwsCosts()}
              disabled={syncingAwsCosts || batchComputing}
              title="Scan AWS account(s), refresh the hourly Cost Explorer ledger, and recompute event costs"
              className="h-7 gap-1.5 px-2 text-xs"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", syncingAwsCosts && "animate-spin")} />
              {syncingAwsCosts ? "Syncing AWS…" : "Sync AWS costs"}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={exportFilteredCsv}
              disabled={filteredEvents.length === 0 || batchComputing}
              className="h-7 gap-1.5 px-2 text-xs"
            >
              {batchComputing ? "Computing costs…" : `Export CSV (${filteredEvents.length})`}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setScheduleOpen(true)} className="h-7 gap-1 px-2 text-xs">
              <FileSpreadsheet className="h-3.5 w-3.5" /> Schedule
            </Button>
            <Button variant="outline" size="sm" onClick={() => setImportOpen(true)} className="h-7 gap-1 px-2 text-xs">
              <Upload className="h-3.5 w-3.5" /> Import
            </Button>
            <Button variant="outline" size="sm" onClick={() => setShortcutsOpen(true)} className="h-7 gap-1 px-2 text-xs">
              <Keyboard className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t pt-2">
          <span className="text-[11px] font-medium text-muted-foreground">View</span>
          <div className="flex rounded border border-input p-0.5">
            {([
              { id: "table", label: "Table", icon: Table2 },
              { id: "month", label: "Month", icon: CalendarDays },
              { id: "week", label: "Week", icon: CalendarRange },
            ] as const).map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => setViewMode(v.id)}
                className={cn(
                  "flex items-center gap-1 rounded px-2 py-0.5 text-[11px]",
                  viewMode === v.id ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"
                )}
              >
                <v.icon className="h-3 w-3" /> {v.label}
              </button>
            ))}
          </div>
          <span className="mx-1 hidden h-4 w-px bg-border sm:block" />
          {duplicateCount > 0 && (
            <>
              <button
                type="button"
                onClick={() => setShowDuplicates((v) => !v)}
                className={cn(
                  "rounded-md border px-2 py-1 text-[11px] font-medium transition-colors",
                  showDuplicates
                    ? "border-red-500 bg-red-500/10 text-red-600 dark:text-red-400"
                    : "border-border text-muted-foreground hover:text-foreground"
                )}
              >
                {showDuplicates ? "Hide duplicates" : `Show duplicates (${duplicateCount})`}
              </button>
              <Button variant="outline" size="sm" onClick={openDuplicateDialog} className="h-7 gap-1 border-red-500/40 px-2 text-xs text-red-600 dark:text-red-400">
                Resolve duplicates
              </Button>
            </>
          )}
          <span className="mx-1 hidden h-4 w-px bg-border sm:block" />
          <Bookmark className="h-3.5 w-3.5 text-primary" />
          <select
            value={savedViewId}
            onChange={(e) => applySavedView(e.target.value)}
            className="h-7 w-36 rounded border border-input bg-background px-1.5 text-xs text-foreground"
            aria-label="Saved views"
          >
            <option value="">Saved views…</option>
            {savedViews.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
          <Button variant="outline" size="sm" onClick={() => setSaveViewOpen(true)} className="h-7 px-2 text-xs">Save view</Button>
          {savedViewId && (
            <button type="button" onClick={deleteSavedView} className="text-[11px] text-muted-foreground hover:text-destructive underline-offset-2 hover:underline">
              Delete
            </button>
          )}
          <span className="mx-1 hidden h-4 w-px bg-border sm:block" />
          <div className="relative">
            <Button variant="outline" size="sm" onClick={() => setColumnsOpen((v) => !v)} className="h-7 gap-1 px-2 text-xs">
              <Columns3 className="h-3.5 w-3.5" /> Columns
            </Button>
            {columnsOpen && (
              <div className="absolute right-0 top-full z-40 mt-1 w-40 rounded-md border bg-popover p-2 text-xs shadow-lg">
                {[
                  ["time", "Start — End"], ["status", "Status"], ["region", "Region"],
                  ["cost", "Incremental cost"], ["actual", "Actual"], ["baseline", "Baseline-covered"],
                  ["dailyAvg", "Daily avg"], ["expected", "Expected"], ["peak", "Peak"], ["vsExp", "vs Exp"],
                ].map(([key, label]) => (
                  <label key={key} className="flex items-center gap-2 py-0.5">
                    <input
                      type="checkbox"
                      checked={visibleColumns[key] ?? true}
                      onChange={(e) => setVisibleColumns((prev) => ({ ...prev, [key]: e.target.checked }))}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            )}
          </div>
          <span className="ml-auto text-[10px] text-muted-foreground">
            Shortcuts: <kbd>T</kbd> table · <kbd>M</kbd> month · <kbd>W</kbd> week · <kbd>E</kbd> export · <kbd>?</kbd> help
          </span>
        </div>
      </div>

      {/* Non-event incremental cost by customer */}
      <Card>
        <CardHeader className="pb-2 pt-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-sm">
                <Info className="h-4 w-4 text-primary" /> Customer non-event incremental cost
              </CardTitle>
              <CardDescription className="text-[11px]">
                Hourly customer spend above the 14-day median baseline on hours outside mapped event windows
                (pre/post buffers included).
                {nonEventCost ? ` · ${fmtDate(nonEventCost.periodStart)} – ${fmtDate(nonEventCost.periodEnd)}` : ""}
              </CardDescription>
            </div>
            {nonEventCost ? (
              <Badge variant="outline" className="font-mono text-[10px]">
                Non-event incremental {fmtCurrency(nonEventIncrementalTotal)}
              </Badge>
            ) : null}
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {nonEventLoading ? (
            <div className="px-3 pb-3">
              <LoadingChart height={80} label="Computing non-event incremental cost…" />
            </div>
          ) : nonEventError ? (
            <p className="px-4 pb-3 text-xs text-amber-600">Unable to compute non-event cost: {nonEventError}</p>
          ) : nonEventRows.length === 0 ? (
            <p className="px-4 pb-3 text-xs text-muted-foreground">
              No customer-attributed cost data for this period.
            </p>
          ) : (
            <div className="max-h-60 overflow-auto">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-card">
                  <tr className="border-b text-left text-[10px] uppercase tracking-wide text-muted-foreground">
                    <th className="px-4 py-1.5 font-medium">Customer</th>
                    <th className="px-4 py-1.5 text-right font-medium">Non-event days</th>
                    <th className="px-4 py-1.5 text-right font-medium">Non-event hours</th>
                    <th className="px-4 py-1.5 text-right font-medium">Non-event spend</th>
                    <th className="px-4 py-1.5 text-right font-medium">Baseline / hr</th>
                    <th className="px-4 py-1.5 text-right font-medium">Incremental cost</th>
                  </tr>
                </thead>
                <tbody>
                  {nonEventRows.map((c) => (
                    <tr key={c.customer} className="border-b last:border-0 hover:bg-muted/30">
                      <td className="px-4 py-1.5 font-medium">{c.customer}</td>
                      <td className="px-4 py-1.5 text-right font-mono text-muted-foreground">{c.nonEventDays}</td>
                      <td className="px-4 py-1.5 text-right font-mono text-muted-foreground">{c.nonEventHours}</td>
                      <td className="px-4 py-1.5 text-right font-mono">{fmtCurrency(c.nonEventCostUsd)}</td>
                      <td className="px-4 py-1.5 text-right font-mono text-muted-foreground">{fmtHourly(c.baselineHourlyUsd)}</td>
                      <td className="px-4 py-1.5 text-right font-mono font-semibold text-amber-600">
                        {fmtCurrency(c.nonEventIncrementalCostUsd)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Group Mapper — bulk-assign event name patterns to customers */}
      {eventGroups.length > 0 && (
        <Card>
          <CardHeader className="pb-2 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-sm">Link event groups to customers</CardTitle>
                <CardDescription className="flex flex-wrap items-center gap-2 text-xs">
                  <span>{eventGroups.length} name patterns · select a customer per row then click Link</span>
                  <label className="flex items-center gap-1 text-[10px] text-muted-foreground">
                    <input type="checkbox" checked={rememberRule} onChange={(e) => setRememberRule(e.target.checked)} />
                    Remember as mapping rule
                  </label>
                </CardDescription>
              </div>
              <div className="flex items-center gap-2">
                {Object.keys(groupSuggestions).length > 0 && (
                  <Button variant="outline" size="sm" className="h-7 px-2 text-[11px]" onClick={() => void applyAllSuggestions()}>
                    Apply suggested ({Object.values(groupSuggestions).filter((s) => s.confidence >= 45).length})
                  </Button>
                )}
                <button
                  type="button"
                  onClick={() => setShowGroupMapper((v) => !v)}
                  className="text-xs text-muted-foreground hover:text-foreground"
                >
                  {showGroupMapper ? "Hide" : "Show"} ({eventGroups.length})
                </button>
              </div>
            </div>
          </CardHeader>
          {showGroupMapper && (
            <CardContent className="p-0">
              <div className="max-h-72 overflow-y-auto">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-card">
                    <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                      <th className="px-4 py-2">Event name pattern</th>
                      <th className="px-4 py-2">Events</th>
                      <th className="px-4 py-2">Assign to customer</th>
                      <th className="px-4 py-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {eventGroups.map(({ token, ids, sample }) => (
                      <tr key={token} className="border-b hover:bg-muted/30">
                        <td className="px-4 py-2">
                          <p className="font-medium">{token}</p>
                          <p className="text-[11px] text-muted-foreground truncate max-w-xs">{sample}</p>
                          {groupSuggestions[token] && (
                            <p className="mt-0.5 text-[10px] text-primary">
                              Suggested: {groupSuggestions[token].customerName} ({groupSuggestions[token].confidence}%) · {groupSuggestions[token].reason}
                            </p>
                          )}
                        </td>
                        <td className="px-4 py-2 text-muted-foreground">{ids.length}</td>
                        <td className="px-4 py-2">
                          <select
                            className="rounded border border-input bg-background px-2 py-1 text-xs text-foreground w-[120px]"
                            value={groupPicks[token] || ""}
                            onChange={(e) => setGroupPicks((prev) => ({ ...prev, [token]: e.target.value }))}
                          >
                            <option value="">— pick customer —</option>
                            <option value="__IGNORE__">🚫 Ignore (exclude from analysis)</option>
                            {customerList.map((c) => (
                              <option key={c.id} value={c.id}>{c.name}</option>
                            ))}
                          </select>
                        </td>
                        <td className="px-4 py-2">
                          <button
                            type="button"
                            disabled={!groupPicks[token] || linkingGroup === token}
                            onClick={() => linkGroup(token, ids)}
                            className="rounded bg-primary px-3 py-1 text-xs text-primary-foreground disabled:opacity-40"
                          >
                            {linkingGroup === token ? "Linking…" : `Link ${ids.length}`}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          )}
        </Card>
      )}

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
        <div className="ml-auto">
          <button
            type="button"
            onClick={() => setZeroCostOnly((v) => !v)}
            className={cn(
              "rounded-md border px-3 py-1 text-xs font-medium transition-colors",
              zeroCostOnly
                ? "border-amber-500 bg-amber-500/10 text-amber-600 dark:text-amber-400"
                : "border-border text-muted-foreground hover:text-foreground"
            )}
          >
            {zeroCostOnly ? "✕ Has cost" : "Has cost"}
          </button>
        </div>
      </div>

      {/* Events Table / Calendar view */}
      {viewMode !== "table" ? (
        <Card>
          <CardContent className="p-0">
            {loading ? (
              <LoadingChart height={260} label="Loading calendar events..." />
            ) : (
              <PlannedEventsCalendarView
                events={filteredEvents}
                analysisMap={calendarCostMap}
                mode={viewMode}
                onModeChange={(m) => setViewMode(m)}
                viewDate={calendarDate}
                onViewDateChange={setCalendarDate}
                onEventClick={(e) => void openCalendarEvent(e)}
              />
            )}
          </CardContent>
        </Card>
      ) : (
      <Card>
        <CardContent className="p-0">
          {loading ? (
            <LoadingChart height={240} label="Syncing Google Calendar & Cost Explorer..." />
          ) : filteredEvents.length === 0 ? (
            <p className="py-16 text-center text-sm text-muted-foreground">
              {batchComputing ? "Computing event costs…" : "No events found in this view."}
            </p>
          ) : (
            <>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/40 text-left text-[10px] uppercase tracking-wider text-muted-foreground">
                    <th className="px-3 py-1.5 font-medium">Customer</th>
                    <th className="px-3 py-1.5 font-medium">Event</th>
                    {visibleColumns.time && <th className="px-3 py-1.5 font-medium">Start — End</th>}
                    {visibleColumns.status && <th className="px-3 py-1.5 font-medium">Status</th>}
                    {visibleColumns.region && <th className="px-3 py-1.5 font-medium">Region</th>}
                    {visibleColumns.cost && (
                      <th className="px-3 py-1.5 text-right font-medium">
                        Incremental cost {batchComputing && <span className="text-[9px] text-muted-foreground animate-pulse">computing…</span>}
                      </th>
                    )}
                    {visibleColumns.actual && <th className="px-3 py-1.5 text-right font-medium">Actual</th>}
                    {visibleColumns.baseline && <th className="px-3 py-1.5 text-right font-medium">Baseline-covered</th>}
                    {visibleColumns.dailyAvg && <th className="px-3 py-1.5 text-right font-medium">Daily avg</th>}
                    {visibleColumns.expected && <th className="px-3 py-1.5 text-right font-medium">Expected</th>}
                    {visibleColumns.peak && <th className="px-3 py-1.5 text-right font-medium">Peak</th>}
                    {visibleColumns.vsExp && <th className="px-3 py-1.5 text-right font-medium">vs Exp</th>}
                  </tr>
                </thead>
                <tbody>
                  {pagedEvents.map((ev) => {
                    const isExpanded = expandedEventId === ev.id;
                    const an = analysisMap[ev.id];
                    const stats = an?.trafficStats;
                    const warn = warningsMap[ev.id];
                    const approval = insightsMap[ev.id]?.approval;
                    return (
                      <React.Fragment key={ev.id}>
                        <tr
                          onClick={() => toggleExpand(ev)}
                          className={cn("cursor-pointer border-b transition-colors hover:bg-muted/40", isExpanded && "bg-muted/60")}
                        >
                          <td className="px-3 py-1.5 font-semibold" onClick={(e) => e.stopPropagation()}>
                            <div className="flex items-center gap-1">
                              <span className="cursor-pointer shrink-0" onClick={() => toggleExpand(ev)}>
                                {isExpanded ? <ChevronDown className="h-3.5 w-3.5 text-primary" /> : <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />}
                              </span>
                              {ev.customer && ev.customer !== "Unmapped" ? (
                                <div className="flex flex-col gap-0.5 min-w-0">
                                  <span className="text-xs font-semibold leading-tight truncate">{ev.customer}</span>
                                  <select
                                    className="w-36 rounded border border-input bg-background px-1 py-0 text-[10px] text-muted-foreground outline-none"
                                    value={ev.customerId || ""}
                                    onChange={(e) => { if (e.target.value) assignCustomer([ev.id], e.target.value); }}
                                  >
                                    <option value="">change…</option>
                                    <option value="__IGNORE__">🚫 Ignore</option>
                                    {customerList.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                                  </select>
                                </div>
                              ) : (
                                <select
                                  className="w-36 rounded border border-input bg-background px-1 py-0.5 text-[10px] text-muted-foreground outline-none"
                                  defaultValue=""
                                  onChange={(e) => { if (e.target.value) assignCustomer([ev.id], e.target.value); }}
                                >
                                  <option value="" disabled>assign…</option>
                                  <option value="__IGNORE__">🚫 Ignore</option>
                                  {customerList.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                                </select>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-1.5 text-xs text-foreground">
                            <div className="flex flex-wrap items-center gap-1">
                              <span>{ev.summary}</span>
                              {warn?.isDuplicate && (
                                <Badge variant="destructive" className="px-1 py-0 text-[9px]" title={`Possible duplicate of ${warn.duplicateOf}`}>
                                  duplicate
                                </Badge>
                              )}
                              {warn && warn.overlaps.length > 0 && !warn.isDuplicate && (
                                <Badge variant="outline" className="px-1 py-0 text-[9px] text-amber-600" title={`Overlaps: ${warn.overlaps.map((o) => o.summary).join("; ")}`}>
                                  <AlertTriangle className="mr-0.5 h-2.5 w-2.5" /> {warn.overlaps.length} overlap
                                </Badge>
                              )}
                              {approval && approval.status !== "approved" && (
                                <Badge variant="outline" className="px-1 py-0 text-[9px] capitalize">{approval.status}</Badge>
                              )}
                            </div>
                          </td>
                          {visibleColumns.time && (
                            <td className="px-3 py-1.5 text-[11px] text-muted-foreground whitespace-nowrap">
                              {fmtDateTime(ev.startsAt)}<br/>{fmtDateTime(ev.endsAt).split(", ")[1] || fmtDateTime(ev.endsAt)}
                            </td>
                          )}
                          {visibleColumns.status && (
                            <td className="px-3 py-1.5">
                              <Badge variant={ev.status === "active" ? "destructive" : ev.status === "upcoming" ? "default" : "secondary"} className="text-[10px] px-1.5 py-0">
                                {ev.status}
                              </Badge>
                            </td>
                          )}
                          {visibleColumns.region && <td className="px-3 py-1.5 text-[11px] text-muted-foreground">{ev.region}</td>}
                          {visibleColumns.cost && (
                            <td className="px-3 py-1.5 text-right font-mono text-xs font-semibold">
                              {ev.customer && ev.customer !== "Unmapped" ? (
                                an?.costSource === "ledger-measured" ? (
                                  <div className="flex flex-col items-end leading-tight">
                                    <span className="text-emerald-600">{fmtCurrency(an.incrementalCostUsd ?? 0)}</span>
                                    {(() => {
                                      const daily = eventDailyCost(ev, an);
                                      const baseDaily = eventBaselineDaily(an);
                                      if (daily != null && daily > 0) {
                                        return (
                                          <span
                                            className="text-[9px] font-normal text-muted-foreground"
                                            title="Window total normalized to 24h vs baseline daily run-rate (hourly baseline × 24)"
                                          >
                                            Daily {fmtCurrency(daily)}
                                            {baseDaily != null && baseDaily > 0 ? ` · Baseline ${fmtCurrency(baseDaily)}` : ""}
                                          </span>
                                        );
                                      }
                                      return null;
                                    })()}
                                  </div>
                                ) : an?.costSource === "fleet-estimated" ? (
                                  <div className="flex flex-col items-end leading-tight">
                                    <span className="text-amber-600" title="Estimated fleet window cost — no billing data for this period">
                                      ~{fmtCurrency(an.totalCostUsd ?? 0)}
                                    </span>
                                    <span className="text-[9px] font-normal text-muted-foreground">fleet estimated</span>
                                  </div>
                                ) : an ? (
                                  <span className="text-muted-foreground">—</span>
                                ) : (
                                  <div className="flex flex-col items-end leading-tight">
                                    <span className="text-muted-foreground">—</span>
                                    {ev.windowCostUsd != null && (
                                      <span className="text-[9px] font-normal text-muted-foreground">window {fmtCurrency(ev.windowCostUsd)}</span>
                                    )}
                                  </div>
                                )
                              ) : "—"}
                            </td>
                          )}
                          {visibleColumns.actual && (
                            <td className="px-3 py-1.5 text-right font-mono text-[11px]">
                              {an?.totalCostUsd != null ? fmtCurrency(an.totalCostUsd) : "—"}
                            </td>
                          )}
                          {visibleColumns.baseline && (
                            <td
                              className="px-3 py-1.5 text-right font-mono text-[11px]"
                              title={
                                an && an.baselineCostUsd != null
                                  ? `Actual spend covered by baseline · potential baseline ${fmtCurrency(an.baselineCostUsd)}${eventUnusedBaseline(an) > 0.01 ? ` · unused baseline capacity ${fmtCurrency(eventUnusedBaseline(an))}` : ""}`
                                  : undefined
                              }
                            >
                              {eventBaselineCovered(an) != null ? fmtCurrency(eventBaselineCovered(an)!) : "—"}
                            </td>
                          )}
                          {visibleColumns.dailyAvg && (
                            <td className="px-3 py-1.5 text-right font-mono text-[11px]">
                              {eventBaselineDaily(an) != null ? `${fmtCurrency(eventBaselineDaily(an)!)}/d` : "—"}
                            </td>
                          )}
                          {visibleColumns.expected && <td className="px-3 py-1.5 text-right font-mono text-xs">{fmtTraffic(ev.expectedTraffic)}</td>}
                          {visibleColumns.peak && (
                            <td className="px-3 py-1.5 text-right font-mono text-xs font-bold text-primary">
                              {stats ? fmtTraffic(stats.maxPeak) : fmtTraffic(Math.round(ev.expectedTraffic * 1.1))}
                            </td>
                          )}
                          {visibleColumns.vsExp && (
                            <td className={`px-3 py-1.5 text-right font-mono text-[11px] ${stats && stats.vsExpectedPct > 0 ? "text-red-500" : "text-emerald-500"}`}>
                              {stats ? `${stats.vsExpectedPct > 0 ? "+" : ""}${stats.vsExpectedPct}%` : "—"}
                            </td>
                          )}
                        </tr>

                        {isExpanded && (
                          <tr className="bg-muted/20 border-b">
                            <td colSpan={visibleColumnCount} className="p-4">
                              <div className="rounded-xl border bg-card p-4 space-y-4 shadow-inner">
                                <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-3">
                                  <div>
                                    <h3 className="flex min-w-0 items-center gap-1.5 text-xs font-semibold">
                                      <span className="shrink-0">Event cost for</span>
                                      <span className="truncate text-primary" title={`[${ev.customer} — ${ev.summary}]`}>
                                        [{ev.customer} — {ev.summary}]
                                      </span>
                                    </h3>
                                    <p className="text-xs text-muted-foreground">
                                      Account-wide cost measured from the hourly cost ledger between {fmtDateTime(an?.windowStart || ev.startsAt)} and {fmtDateTime(an?.windowEnd || ev.endsAt)} (event hours plus pre/post buffer).
                                      Incremental cost is the spend above the account&rsquo;s normal running rate — the same window you see in the Cost Explorer&rsquo;s default &ldquo;All customers&rdquo; view.
                                    </p>
                                    <p className="text-[10px] text-muted-foreground">
                                      UTC window: {an?.windowStart ? an.windowStart.slice(0, 16).replace("T", " ") : "—"} → {an?.windowEnd ? an.windowEnd.slice(0, 16).replace("T", " ") : "—"}
                                      {an?.coveragePct != null && ` · data coverage ${an.coveragePct}%`}
                                    </p>
                                  </div>
                                  <div className="text-right">
                                    <span className="text-xs text-muted-foreground flex items-center justify-end gap-1">
                                      {an?.costSource === "fleet-estimated" ? "Est. fleet window cost" : "Incremental event cost"}
                                      <IncrementalCostInfoButton analysis={an} eventLabel={`[${ev.customer} — ${ev.summary}]`} />
                                    </span>
                                    <span className={cn("text-xl font-bold font-mono", an?.costSource === "fleet-estimated" ? "text-amber-600" : "text-emerald-600")}>
                                      {analyzingId === ev.id ? "Analyzing..." : an?.costSource === "fleet-estimated"
                                        ? "~" + fmtCurrency(an?.totalCostUsd ?? 0)
                                        : fmtCurrency(an?.incrementalCostUsd ?? 0)}
                                    </span>
                                    {an && an.costSource === "ledger-measured" ? (
                                      <span className="text-[10px] text-muted-foreground block font-mono">
                                        Σ max(0, hourly − {fmtCurrency(an.hourlyBaselineUsd ?? 0)}/hr) over {an.windowHours ?? 0}h
                                        {an.baselineIsManual ? <span className="ml-1 text-amber-500">(manual)</span> : null}
                                      </span>
                                    ) : null}
                                  </div>
                                </div>

                                {an && an.costSource === "ledger-measured" ? (
                                  <div className="grid gap-2 sm:grid-cols-3">
                                    <div className="rounded-lg border bg-background px-3 py-2">
                                      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Baseline capacity</div>
                                      <div className="font-mono text-sm font-semibold">{fmtCurrency(an.hourlyBaselineUsd ?? 0)}/hr</div>
                                      {an.ratePerInstanceUsd ? (
                                        <div className="text-[10px] text-muted-foreground font-mono">
                                          ≈ {an.baselineInstances ?? 0} instance-equivalents
                                        </div>
                                      ) : null}
                                    </div>
                                    <div className="rounded-lg border bg-background px-3 py-2">
                                      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Scaled capacity (peak)</div>
                                      <div className="font-mono text-sm font-semibold">{fmtCurrency(an.hourlyScaledUsd ?? 0)}/hr</div>
                                      {an.ratePerInstanceUsd ? (
                                        <div className="text-[10px] text-muted-foreground font-mono">
                                          ≈ {an.scaledInstances ?? 0} instance-equivalents
                                        </div>
                                      ) : null}
                                    </div>
                                    <div className="rounded-lg border bg-background px-3 py-2">
                                      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Window total (ties to Cost Explorer)</div>
                                      <div className="font-mono text-sm font-semibold">{fmtCurrency(an.totalCostUsd)}</div>
                                      <div className="text-[10px] text-muted-foreground font-mono">
                                        {fmtCurrency(eventBaselineCovered(an) ?? 0)} baseline-covered + {fmtCurrency(an.incrementalCostUsd ?? 0)} incremental = {fmtCurrency(an.totalCostUsd)}
                                      </div>
                                      {eventUnusedBaseline(an) > 0.01 ? (
                                        <div
                                          className="text-[10px] text-muted-foreground/80 font-mono"
                                          title="Potential baseline not used because actual hourly spend was below the baseline rate"
                                        >
                                          Potential baseline {fmtCurrency(an.baselineCostUsd ?? 0)} · {fmtCurrency(eventUnusedBaseline(an))} unused baseline capacity
                                        </div>
                                      ) : null}
                                    </div>
                                  </div>
                                ) : null}

                                {an && an.costSource === "no-ledger" ? (
                                  <div className="rounded-lg border border-dashed bg-background px-3 py-2 text-xs text-muted-foreground">
                                    No cost ledger coverage for this window yet, so the cost is not estimated. It will appear once the billing data for this period has been ingested.
                                  </div>
                                ) : null}

                                {an && an.costSource === "fleet-estimated" ? (
                                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 space-y-1">
                                    <div className="font-medium">Estimated from fleet spend — billing data not yet ingested for this period</div>
                                    <div className="font-mono text-amber-700">
                                      {fmtCurrency(an.hourlyBaselineUsd ?? 0)}/hr fleet rate × {an.windowHours ?? 0}h window
                                    </div>
                                  </div>
                                ) : null}

                                {an && an.completed === false ? (
                                  <div className="rounded-lg border border-dashed bg-background px-3 py-2 text-xs text-muted-foreground">
                                    This event has not finished yet. Cost is measured from the ledger once the window closes, so nothing is shown in the meantime.
                                  </div>
                                ) : null}

                                {/* Per-event analysis window + manual baseline on one row */}
                                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border bg-background px-3 py-2.5">
                                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                                    <Clock3 className="h-4 w-4 shrink-0 text-primary" />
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
                                      className="h-7 px-3 text-xs"
                                      onClick={() => applyBuffers(ev)}
                                      disabled={savingBuffers === ev.id}
                                    >
                                      {savingBuffers === ev.id ? "Applying…" : "Apply window & re-analyze"}
                                    </Button>
                                  </div>

                                  <span className="hidden h-5 w-px shrink-0 bg-border lg:inline-block" aria-hidden="true" />

                                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                                    <Info className="h-4 w-4 shrink-0 text-primary" />
                                    <span className="text-xs font-medium">Baseline cost:</span>
                                    <span className="text-xs text-muted-foreground">$/day</span>
                                    <input
                                      type="number"
                                      min={0}
                                      step={1}
                                      placeholder={an?.hourlyBaselineUsd ? `auto (${fmtCurrency(an.hourlyBaselineUsd * 24)}/day)` : "auto (14-day median)"}
                                      value={baselineDrafts[ev.id] ?? (ev.manualBaselineDailyUsd != null ? String(ev.manualBaselineDailyUsd) : "")}
                                      onChange={(e) => setBaselineDrafts((prev) => ({ ...prev, [ev.id]: e.target.value }))}
                                      className="w-28 rounded bg-muted px-1.5 py-1 text-center font-mono text-xs"
                                      aria-label="Manual baseline cost per day USD"
                                    />
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      className="h-7 px-3 text-xs"
                                      onClick={() => void saveBaseline(ev)}
                                      disabled={savingBaseline === ev.id}
                                    >
                                      {savingBaseline === ev.id ? "Saving…" : "Apply & re-analyze"}
                                    </Button>
                                    {ev.manualBaselineDailyUsd != null && (
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        className="h-7 px-2 text-xs text-muted-foreground"
                                        onClick={() => {
                                          setBaselineDrafts((prev) => { const next = { ...prev }; delete next[ev.id]; return next; });
                                          void saveBaseline(ev, null);
                                        }}
                                        disabled={savingBaseline === ev.id}
                                      >
                                        Use auto
                                      </Button>
                                    )}
                                    {ev.manualBaselineDailyUsd != null && (
                                      <Badge variant="secondary" className="text-[10px]">manual override</Badge>
                                    )}
                                  </div>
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

                                <TrafficSplitPanel
                                  split={trafficByEvent[ev.id] ?? null}
                                  loading={!!trafficLoading[ev.id]}
                                  error={trafficErrors[ev.id] ?? null}
                                  highlightCustomer={ev.customer}
                                />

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
                                    {an?.mappedAssetsCount ? (
                                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/40 px-3 py-2 text-xs">
                                        <div className="flex items-center gap-2">
                                          <Server className="h-4 w-4 text-primary shrink-0" />
                                          <span className="font-semibold text-foreground">{ev.customer} Cloud Footprint:</span>
                                          <Badge variant="secondary" className="font-mono text-[10px] font-semibold">
                                            {an.mappedAssetsCount} mapped asset{an.mappedAssetsCount > 1 ? "s" : ""}
                                          </Badge>
                                          <span className="text-muted-foreground">
                                            ({fmtCurrency(an.monthlyFleetSpend ?? 0)}/mo fleet run rate)
                                          </span>
                                        </div>
                                        <Link href="/dashboard/assets-mapping" className="text-primary hover:underline font-medium text-[11px]">
                                          View on Assets Mapping →
                                        </Link>
                                      </div>
                                    ) : null}

                                                                        <ServicesBreakdownTable analysis={an} />

{an?.mappedAssets && an.mappedAssets.length > 0 ? (
                                      <div className="rounded-lg border bg-muted/20 p-3 space-y-2">
                                        <div className="flex items-center justify-between text-xs">
                                          <span className="font-semibold text-foreground flex items-center gap-1.5">
                                            <Server className="h-3.5 w-3.5 text-primary" />
                                            <span>
                                              Mapped Assets for {ev.customer} ({an.mappedAssets.length}
                                              {(an.mappedAssetsCount ?? 0) > an.mappedAssets.length ? ` of ${an.mappedAssetsCount}` : ""}):
                                            </span>
                                          </span>
                                          <span className="flex items-center gap-3 shrink-0 font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
                                            <span className="w-[5.5rem] text-right">$ / hour</span>
                                            <span className="w-[6rem] text-right">$ / month</span>
                                          </span>
                                        </div>
                                        <div className="max-h-48 overflow-y-auto space-y-1 text-[11px] font-mono">
                                          {an.mappedAssets.map((asset, ai) => (
                                            <div key={ai} className="flex items-center justify-between gap-3 rounded bg-background/80 px-2.5 py-1.5 border border-border/50">
                                              <div className="flex items-center gap-2 truncate">
                                                <span className="h-1.5 w-1.5 rounded-full bg-primary shrink-0" />
                                                <span className="font-semibold text-foreground truncate font-sans">{asset.name}</span>
                                                <span className="text-muted-foreground truncate max-w-[150px]">({asset.resourceId})</span>
                                              </div>
                                              <div className="flex items-center gap-3 shrink-0 text-muted-foreground">
                                                <AwsServiceLabel service={asset.service} iconSize={13} />
                                                <span>{asset.resourceType}</span>
                                                <span>{asset.region}</span>
                                                <span className="tabular-nums w-[5.5rem] text-right">{fmtHourly(asset.hourlyUsd)}/hr</span>
                                                <span className="tabular-nums w-[6rem] text-right">{fmtCurrency(asset.spend)}/mo</span>
                                              </div>
                                            </div>
                                          ))}
                                        </div>
                                      </div>
                                    ) : null}
                                  </div>
                                )}

                                <PlannedEventInsightsPanel
                                  eventId={ev.id}
                                  insight={insightsMap[ev.id] ?? null}
                                  loading={insightsLoadingId === ev.id}
                                  baselineDraft={baselineDrafts[ev.id] ?? ""}
                                  onBaselineDraft={(v) => setBaselineDrafts((prev) => ({ ...prev, [ev.id]: v }))}
                                  onSaveBaseline={() => void saveBaseline(ev)}
                                  savingBaseline={savingBaseline === ev.id}
                                  onApproval={(status, note) => void setApproval(ev, status, note)}
                                  approvalSaving={approvalSaving === ev.id}
                                  onRecalculate={() => void recalculateEvent(ev)}
                                  onCopyDebrief={() => void copyDebrief(ev)}
                                  onDownloadDebrief={() => downloadDebrief(ev)}
                                />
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

            {/* Mobile compact cards */}
            <div className="divide-y md:hidden">
              {pagedEvents.map((ev) => {
                const an = analysisMap[ev.id];
                const warn = warningsMap[ev.id];
                const expanded = expandedEventId === ev.id;
                return (
                  <div key={ev.id}>
                    <button
                      type="button"
                      onClick={() => void toggleExpand(ev)}
                      className={cn("block w-full p-3 text-left hover:bg-muted/40", expanded && "bg-muted/50")}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold">{ev.customer}</p>
                          <p className="line-clamp-2 text-[11px] text-muted-foreground">{ev.summary}</p>
                        </div>
                        <span className="flex shrink-0 flex-col items-end font-mono text-xs font-semibold">
                          {an?.costSource === "ledger-measured" ? (
                            <span className="text-emerald-600">{fmtCurrency(an.incrementalCostUsd ?? 0)}</span>
                          ) : an?.costSource === "fleet-estimated" ? (
                            <span className="text-amber-600">~{fmtCurrency(an.totalCostUsd ?? 0)}</span>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                          {(() => {
                            const daily = eventDailyCost(ev, an);
                            if (daily == null || daily <= 0) return null;
                            const baseDaily = eventBaselineDaily(an);
                            return (
                              <span className="text-[9px] font-normal text-muted-foreground">
                                Daily {fmtCurrency(daily)}{baseDaily != null && baseDaily > 0 ? ` · Baseline ${fmtCurrency(baseDaily)}` : ""}
                              </span>
                            );
                          })()}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                        <span>{fmtDateTime(ev.startsAt)}</span>
                        <Badge variant={ev.status === "active" ? "destructive" : ev.status === "upcoming" ? "default" : "secondary"} className="px-1 py-0 text-[9px]">
                          {ev.status}
                        </Badge>
                        {warn?.isDuplicate && <Badge variant="destructive" className="px-1 py-0 text-[9px]">duplicate</Badge>}
                        {warn && warn.overlaps.length > 0 && !warn.isDuplicate && (
                          <Badge variant="outline" className="px-1 py-0 text-[9px]">{warn.overlaps.length} overlap</Badge>
                        )}
                        {an?.coveragePct != null && an.coveragePct < 75 && (
                          <Badge variant="outline" className="px-1 py-0 text-[9px] text-amber-600">{an.coveragePct}% coverage</Badge>
                        )}
                        <span>· {fmtTraffic(ev.expectedTraffic)} expected</span>
                      </div>
                    </button>
                    {expanded && (
                      <div className="space-y-2 border-t bg-muted/20 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-muted-foreground">
                          <span>
                            Incremental {fmtCurrency(an?.incrementalCostUsd ?? 0)} · Window {fmtCurrency(an?.totalCostUsd ?? 0)} · Baseline-covered {fmtCurrency(eventBaselineCovered(an) ?? 0)}{eventUnusedBaseline(an) > 0.01 ? ` · Unused baseline ${fmtCurrency(eventUnusedBaseline(an))}` : ""}
                          </span>
                          <div className="flex gap-1">
                            <Button variant="outline" size="sm" className="h-6 px-2 text-[10px]" onClick={() => { void runAnalysis(ev, ev.preBufferHours ?? 2, ev.postBufferHours ?? 1); void loadInsights(ev, ev.preBufferHours ?? 2, ev.postBufferHours ?? 1); }}>
                              Recalculate
                            </Button>
                          </div>
                        </div>
                        <PlannedEventInsightsPanel
                          eventId={ev.id}
                          insight={insightsMap[ev.id] ?? null}
                          loading={insightsLoadingId === ev.id}
                          baselineDraft={baselineDrafts[ev.id] ?? ""}
                          onBaselineDraft={(v) => setBaselineDrafts((prev) => ({ ...prev, [ev.id]: v }))}
                          onSaveBaseline={() => void saveBaseline(ev)}
                          savingBaseline={savingBaseline === ev.id}
                          onApproval={(status, note) => void setApproval(ev, status, note)}
                          approvalSaving={approvalSaving === ev.id}
                          onRecalculate={() => void recalculateEvent(ev)}
                          onCopyDebrief={() => void copyDebrief(ev)}
                          onDownloadDebrief={() => downloadDebrief(ev)}
                        />
                        <TrafficSplitPanel
                          split={trafficByEvent[ev.id] ?? null}
                          loading={!!trafficLoading[ev.id]}
                          error={trafficErrors[ev.id] ?? null}
                          highlightCustomer={ev.customer}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Pagination */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2 text-[11px] text-muted-foreground">
              <span>
                Showing {filteredEvents.length === 0 ? 0 : (safePage - 1) * pageSize + 1}–{Math.min(filteredEvents.length, safePage * pageSize)} of {filteredEvents.length} events
              </span>
              <div className="flex items-center gap-1.5">
                <span>Rows</span>
                <select
                  value={pageSize}
                  onChange={(e) => setPageSize(Number(e.target.value))}
                  className="h-7 rounded border border-input bg-background px-1 text-[11px]"
                  aria-label="Rows per page"
                >
                  {[25, 50, 100, 250].map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
                <Button variant="outline" size="sm" className="h-7 px-2 text-[11px]" disabled={safePage <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                  Prev
                </Button>
                <span>Page {safePage} / {totalPages}</span>
                <Button variant="outline" size="sm" className="h-7 px-2 text-[11px]" disabled={safePage >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>
                  Next
                </Button>
              </div>
            </div>
            </>
          )}
        </CardContent>
      </Card>
      )}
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
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Zap className="h-5 w-5 text-violet-600" /> New Relic — customer traffic queries
            </DialogTitle>
            <DialogDescription>
              Provide the NRQL that aggregates traffic by endpoint. Customer names are extracted from the facet value
              (endpoints look like <code className="rounded bg-muted px-1">netflix/GetEntitlements</code> →{" "}
              <code className="rounded bg-muted px-1">netflix</code>) and mapped to calendar events.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="nrq">NRQL (use {"{start}"} / {"{end}"} placeholders, or they are appended)</Label>
              <textarea
                id="nrq"
                rows={5}
                className="w-full rounded-md border bg-background p-3 font-mono text-xs outline-none"
                placeholder="SELECT min(rate(count(*), 1 minute)) AS minRpm, average(rate(count(*), 1 minute)) AS avgRpm, max(rate(count(*), 1 minute)) AS maxRpm FROM Transaction FACET transactionName"
                value={nrCfg.query}
                onChange={(e) => setNrCfg((p) => ({ ...p, query: e.target.value }))}
              />
              <p className="text-[11px] text-muted-foreground">
                Required aliases: <code>minRpm</code>, <code>avgRpm</code>, <code>maxRpm</code> (optional:{" "}
                <code>respMs</code>, <code>p95</code>). FACET on the dimension carrying the customer-prefixed endpoint.
              </p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="nrrx">Customer extraction regex (capture group 1 = customer)</Label>
              <Input
                id="nrrx"
                className="font-mono text-xs"
                value={nrCfg.customerRegex}
                onChange={(e) => setNrCfg((p) => ({ ...p, customerRegex: e.target.value }))}
                placeholder="^\\/+([A-Za-z0-9_.-]+)"
              />
              <p className="text-[11px] text-muted-foreground">
                Default takes the first path segment of the endpoint name. Applies to every facet value returned by the
                query.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <Button size="sm" onClick={saveNrConfig} disabled={nrSaving || !nrCfg.query}>
                {nrSaving ? "Saving…" : "Save query"}
              </Button>
              <Button size="sm" variant="outline" onClick={probeCustomers} disabled={nrProbing}>
                {nrProbing ? "Probing…" : "Preview customers (24h)"}
              </Button>
            </div>

            {nrProbe ? (
              <div className="rounded-lg border p-3">
                {nrProbe.error ? (
                  <p className="text-xs text-destructive">{nrProbe.error}</p>
                ) : nrProbe.customers.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No customers matched in the last {nrProbe.windowHours ?? 24}h.</p>
                ) : (
                  <>
                    <p className="mb-2 text-xs font-medium">
                      Discovered customers (last {nrProbe.windowHours ?? 24}h) — min / avg / max requests per minute:
                    </p>
                    <div className="max-h-44 space-y-1 overflow-y-auto">
                      {nrProbe.customers.slice(0, 50).map((c) => (
                        <div key={c.customer} className="flex items-center justify-between gap-3 rounded bg-muted/40 px-2 py-1 text-xs">
                          <span className="font-medium">{c.customer}</span>
                          <span className="font-mono text-muted-foreground">
                            {c.min.toLocaleString()} / {c.avg.toLocaleString()} / {c.max.toLocaleString()} rpm · {c.endpoints} ep
                          </span>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={dupDialogOpen} onOpenChange={setDupDialogOpen}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-red-600 dark:text-red-400">
              <AlertTriangle className="h-4 w-4" /> Duplicate events ({duplicateCount})
            </DialogTitle>
            <DialogDescription>
              Same customer, same/similar title and near-identical start time. Choose the event to keep per group; the rest are
              marked <strong>Ignore</strong> (persisted and excluded from cost analysis and future re-matches).
              {" "}Exact duplicates (same start and end) can be auto-resolved; duration variants need review.
            </DialogDescription>
          </DialogHeader>
          {duplicateGroups.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">No duplicates detected in the loaded range.</p>
          ) : (
            <div className="space-y-2">
              {duplicateGroups.map((g) => {
                const canonical = g.events[0];
                const selectedKeep = dupKeep[g.canonicalId] || g.canonicalId;
                return (
                  <div key={g.canonicalId} className="rounded-md border p-2">
                    <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="flex items-center gap-1.5 font-semibold">
                        {canonical?.customer || "Customer"} · duplicate group
                        <Badge variant={g.isExact ? "outline" : "default"} className="px-1 py-0 text-[9px]">
                          {g.isExact ? "exact duplicate" : "duration variant"}
                        </Badge>
                      </span>
                      <span className="text-muted-foreground">
                        {g.events.length} entries · durations {g.durations.map((d) => `${d}m`).join(", ")}
                      </span>
                    </div>
                    {!g.isExact && (
                      <p className="mb-1 text-[10px] text-amber-600">
                        Start time matches but durations differ — verify which matches the actual broadcast. Default keeps the longest.
                      </p>
                    )}
                    <div className="space-y-1">
                      {g.events.map((ev) => {
                        const isDup = warningsMap[ev.id]?.isDuplicate;
                        return (
                          <label
                            key={ev.id}
                            className={cn(
                              "flex cursor-pointer items-start gap-2 rounded border px-2 py-1 text-[11px]",
                              selectedKeep === ev.id ? "border-primary bg-primary/5" : "border-border"
                            )}
                          >
                            <input
                              type="radio"
                              name={`dup-${g.canonicalId}`}
                              checked={selectedKeep === ev.id}
                              onChange={() => setDupKeep((prev) => ({ ...prev, [g.canonicalId]: ev.id }))}
                              className="mt-0.5"
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block font-medium">{ev.summary}</span>
                              <span className="block text-[10px] text-muted-foreground">
                                {fmtDateTime(ev.startsAt)} → {fmtDateTime(ev.endsAt)} · expected {fmtTraffic(ev.expectedTraffic)}
                              </span>
                            </span>
                            {selectedKeep === ev.id ? (
                              <Badge variant="outline" className="shrink-0 px-1 py-0 text-[9px] text-primary">keep</Badge>
                            ) : isDup ? (
                              <Badge variant="destructive" className="shrink-0 px-1 py-0 text-[9px]">ignore</Badge>
                            ) : null}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <DialogFooter>
            {(() => {
              const exactGroups = duplicateGroups.filter((g) => g.isExact);
              const exactDupCount = exactGroups.reduce((n, g) => n + g.events.length - 1, 0);
              const variantGroups = duplicateGroups.length - exactGroups.length;
              return (
                <>
                  <Button variant="outline" onClick={() => setDupDialogOpen(false)}>Cancel</Button>
                  {exactGroups.length > 0 && (
                    <Button
                      variant="outline"
                      onClick={() =>
                        void resolveDuplicates(
                          Object.fromEntries(exactGroups.map((g) => [g.canonicalId, dupKeep[g.canonicalId] || g.canonicalId]))
                        )
                      }
                      disabled={resolvingDuplicates}
                    >
                      {resolvingDuplicates ? "Resolving…" : `Auto-ignore exact duplicates (${exactDupCount})`}
                    </Button>
                  )}
                  <Button onClick={() => void resolveDuplicates()} disabled={resolvingDuplicates || duplicateGroups.length === 0}>
                    {resolvingDuplicates
                      ? "Resolving…"
                      : variantGroups > 0
                        ? `Resolve all ${duplicateGroups.length} groups (${duplicateCount} dupes)`
                        : `Ignore ${duplicateCount} duplicate(s)`}
                  </Button>
                </>
              );
            })()}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={saveViewOpen} onOpenChange={setSaveViewOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Save current view</DialogTitle>
            <DialogDescription>Save tab, customer, date range, cost filter and “Has cost” state.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="saved-view-name">View name</Label>
            <Input
              id="saved-view-name"
              value={saveViewName}
              onChange={(e) => setSaveViewName(e.target.value)}
              placeholder="e.g. Sony cost > $5 last 30 days"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSaveViewOpen(false)}>Cancel</Button>
            <Button onClick={saveCurrentView}>Save view</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={scheduleOpen} onOpenChange={setScheduleOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><FileSpreadsheet className="h-4 w-4 text-primary" /> Schedule planned-events export</DialogTitle>
            <DialogDescription>Deliver a CSV or PDF planned-events report on a cadence through Reports.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <div>
              <Label htmlFor="sched-name">Name</Label>
              <Input id="sched-name" value={scheduleForm.name} onChange={(e) => setScheduleForm((p) => ({ ...p, name: e.target.value }))} />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label htmlFor="sched-cadence">Cadence</Label>
                <select
                  id="sched-cadence"
                  value={scheduleForm.cadence}
                  onChange={(e) => setScheduleForm((p) => ({ ...p, cadence: e.target.value }))}
                  className="mt-1 h-8 w-full rounded border border-input bg-background px-2 text-xs"
                >
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                </select>
              </div>
              <div>
                <Label htmlFor="sched-format">Format</Label>
                <select
                  id="sched-format"
                  value={scheduleForm.format}
                  onChange={(e) => setScheduleForm((p) => ({ ...p, format: e.target.value }))}
                  className="mt-1 h-8 w-full rounded border border-input bg-background px-2 text-xs"
                >
                  <option value="CSV">CSV</option>
                  <option value="PDF">PDF / text</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label htmlFor="sched-period">Period</Label>
                <select
                  id="sched-period"
                  value={scheduleForm.period}
                  onChange={(e) => setScheduleForm((p) => ({ ...p, period: e.target.value }))}
                  className="mt-1 h-8 w-full rounded border border-input bg-background px-2 text-xs"
                >
                  <option value="1d">Last 1 day</option>
                  <option value="7d">Last 7 days</option>
                  <option value="30d">Last 30 days</option>
                </select>
              </div>
              <div>
                <Label htmlFor="sched-recipients">Recipients</Label>
                <Input
                  id="sched-recipients"
                  value={scheduleForm.recipients}
                  onChange={(e) => setScheduleForm((p) => ({ ...p, recipients: e.target.value }))}
                  placeholder="ops@example.com"
                />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setScheduleOpen(false)}>Cancel</Button>
            <Button onClick={() => void submitScheduleExport()} disabled={schedulingExport}>
              {schedulingExport ? "Scheduling…" : "Schedule export"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={importOpen} onOpenChange={setImportOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><Upload className="h-4 w-4 text-primary" /> Import event-customer assignments (CSV)</DialogTitle>
            <DialogDescription>
              Columns: <code>event_id,customer</code> or <code>summary,customer</code>. Customer can be a name, ID, or “ignore”.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <input
              type="file"
              accept=".csv,text/csv,text/plain"
              className="text-xs"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                void f.text().then((t) => setImportText(t));
              }}
            />
            <textarea
              rows={7}
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder={"event_id,customer\ncal_xxx,Sony\nsummary,customer"}
              className="w-full rounded-md border bg-background p-2 font-mono text-[11px] outline-none"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setImportOpen(false)}>Cancel</Button>
            <Button onClick={() => void submitImportAssignments()} disabled={importing || !importText.trim()}>
              {importing ? "Importing…" : "Import assignments"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={shortcutsOpen} onOpenChange={setShortcutsOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><Keyboard className="h-4 w-4 text-primary" /> Keyboard shortcuts</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-1.5 text-xs">
            {[
              ["T", "Table view"], ["M", "Month view"], ["W", "Week view"],
              ["E", "Export CSV"], ["R", "Refresh events"], ["/", "Focus search"], ["Esc", "Close pickers / dialogs"], ["?", "Show shortcuts"],
            ].map(([key, label]) => (
              <div key={key} className="flex items-center gap-2">
                <kbd className="rounded border bg-muted px-1.5 py-0.5 font-mono text-[10px]">{key}</kbd>
                <span className="text-muted-foreground">{label}</span>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ServicesBreakdownTable({ analysis }: { analysis?: EventCostAnalysis }) {
  const rows = analysis?.servicesBreakdown || [];
  if (!rows.length) return null;
  const hasAssets = rows.some((r) => r.assetCount != null);
  const hasHourly = rows.some((r) => r.hourlyUsd != null);
  const hasMonthly = rows.some((r) => r.monthlyUsd != null);

  return (
    <div className="overflow-x-auto rounded-lg border bg-background">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b bg-muted/30 text-left text-[11px] uppercase tracking-wide text-muted-foreground">
            <th className="px-3 py-2 font-medium">Service</th>
            <th className="px-3 py-2 text-right font-medium">Cost</th>
            <th className="px-3 py-2 text-right font-medium">Share</th>
            {hasAssets ? <th className="px-3 py-2 text-right font-medium">Assets</th> : null}
            {hasHourly ? <th className="px-3 py-2 text-right font-medium">Hourly</th> : null}
            {hasMonthly ? <th className="px-3 py-2 text-right font-medium">Monthly</th> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((sb, i) => (
            <tr key={sb.service + i} className="border-b last:border-0 hover:bg-muted/30">
              <td className="px-3 py-2">
                <span className="flex min-w-0 items-center gap-2 font-medium">
                  {resolveAwsService(sb.service) ? (
                    <AwsServiceIcon service={sb.service} size={17} />
                  ) : (
                    <Layers className="h-3.5 w-3.5 shrink-0 text-primary" />
                  )}
                  <span className="truncate">{sb.service}</span>
                </span>
              </td>
              <td className="px-3 py-2 text-right font-mono font-semibold">{fmtCurrency(sb.costUsd)}</td>
              <td className="px-3 py-2 text-right font-mono">{sb.sharePct}%</td>
              {hasAssets ? (
                <td className="px-3 py-2 text-right font-mono text-muted-foreground">
                  {sb.assetCount != null ? sb.assetCount : "—"}
                </td>
              ) : null}
              {hasHourly ? (
                <td className="px-3 py-2 text-right font-mono text-muted-foreground">
                  {sb.hourlyUsd != null ? fmtHourly(sb.hourlyUsd) + "/hr" : "—"}
                </td>
              ) : null}
              {hasMonthly ? (
                <td className="px-3 py-2 text-right font-mono text-muted-foreground">
                  {sb.monthlyUsd != null ? fmtCurrency(sb.monthlyUsd) + "/mo" : "—"}
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
