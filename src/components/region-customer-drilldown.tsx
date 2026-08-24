"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AreaChart,
  Area,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  Legend,
} from "recharts";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Calendar,
  ChevronRight,
  Clock,
  Download,
  Globe,
  Layers,
  RefreshCw,
  Search,
  Server,
  TrendingUp,
  Users,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { LoadingChart } from "@/components/charts";
import { TimePicker } from "@/components/time-picker";
import { useTimeTravel } from "@/lib/use-time-travel";
import { fmtCurrency, fmtCurrencyCompact, fmtCompact, fmtPct } from "@/lib/format";
import { cn } from "@/lib/utils";
import type {
  DrillLevel,
  RegionDrilldownPayload,
  RegionSummary,
  CustomerInRegionSummary,
  HourlyRow,
  AssetLegendRow,
} from "@/lib/region-constants";

const DAY_OPTIONS = [
  { label: "24h", days: 1 },
  { label: "7d", days: 7 },
  { label: "14d", days: 14 },
  { label: "30d", days: 30 },
  { label: "90d", days: 90 },
  { label: "1 Year", days: 365 },
];

export function RegionCustomerDrilldown({ className }: { className?: string }) {
  const [level, setLevel] = useState<DrillLevel>("region");
  const [selectedRegion, setSelectedRegion] = useState<string | null>(null);
  const [selectedCustomer, setSelectedCustomer] = useState<string | null>(null);
  const globalTime = useTimeTravel();
  const [days, setDays] = useState(30);
  const [customFrom, setCustomFrom] = useState<string | null>(null);
  const [customTo, setCustomTo] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [data, setData] = useState<RegionDrilldownPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [chartType, setChartType] = useState<"line" | "area">("line");
  const [granularity, setGranularity] = useState<"auto" | "hourly" | "daily">("auto");

  useEffect(() => {
    if (globalTime.range === "custom") {
      setCustomFrom(globalTime.from);
      setCustomTo(globalTime.to);
    } else {
      setDays(globalTime.days);
      setCustomFrom(null);
      setCustomTo(null);
    }
  }, [globalTime.days, globalTime.range, globalTime.from, globalTime.to]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set("level", level);
      params.set("granularity", granularity);
      if (customFrom && customTo) {
        params.set("from", customFrom);
        params.set("to", customTo);
      } else {
        params.set("days", String(days));
      }
      if (selectedRegion) params.set("region", selectedRegion);
      if (selectedCustomer) params.set("customer", selectedCustomer);

      const res = await fetch(`/api/cost/region-drilldown?${params.toString()}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to load drilldown data");
      setData(json);
      if (json.seriesKeys) {
        setSelectedKeys(json.seriesKeys.map((s: { key: string }) => s.key));
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, [level, selectedRegion, selectedCustomer, days, customFrom, customTo, granularity]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Series Toggle Helpers
  const toggleKey = (key: string) => {
    setSelectedKeys((prev) => {
      if (prev.includes(key)) {
        if (prev.length === 1) return prev; // keep at least 1 selected
        return prev.filter((k) => k !== key);
      }
      return [...prev, key];
    });
  };

  const selectOnlyKey = (key: string) => {
    setSelectedKeys([key]);
  };

  const selectAllKeys = () => {
    if (data?.seriesKeys) {
      setSelectedKeys(data.seriesKeys.map((s) => s.key));
    }
  };

  const selectTopN = (n: number) => {
    if (data?.seriesKeys) {
      setSelectedKeys(data.seriesKeys.slice(0, n).map((s) => s.key));
    }
  };

  // Drilldown navigation actions
  const drillIntoRegion = (region: string) => {
    setSelectedRegion(region);
    setSelectedCustomer(null);
    setLevel("customer");
    setSearch("");
  };

  const drillIntoCustomer = (customer: string) => {
    setSelectedCustomer(customer);
    setLevel("hourly");
    setSearch("");
  };

  const goToRegions = () => {
    setSelectedRegion(null);
    setSelectedCustomer(null);
    setLevel("region");
    setSearch("");
  };

  const goToCustomers = () => {
    setSelectedCustomer(null);
    setLevel("customer");
    setSearch("");
  };

  // CSV Export handler
  const exportCsv = () => {
    if (!data) return;
    let headers: string[] = [];
    let rows: Array<Array<string | number>> = [];
    let filename = `cost-drilldown-${level}-${days}d.csv`;

    if (level === "region" && data.regionsTable) {
      headers = ["Region", "Region Name", "Total Spend ($)", "Share (%)", "Customers", "Assets", "Top Customer", "$/Hour"];
      rows = data.regionsTable.map((r) => [
        r.region,
        r.regionName,
        r.totalCost,
        r.sharePct,
        r.customerCount,
        r.assetCount,
        r.topCustomer,
        r.hourlyAvg,
      ]);
    } else if (level === "customer" && data.customersTable) {
      headers = ["Customer", "Region", "Total Spend ($)", "Share (%)", "Assets", "$/Hour", "Top Services"];
      rows = data.customersTable.map((c) => [
        c.customer,
        c.region,
        c.totalCost,
        c.sharePct,
        c.assetCount,
        c.hourlyAvg,
        c.topServices.map((s) => s.service).join("; "),
      ]);
      filename = `cost-drilldown-${selectedRegion}-customers-${days}d.csv`;
    } else if (level === "hourly" && data.hourlyTable) {
      headers = ["Timestamp (UTC)", "Date", "Hour", "Cost ($)", "Top Service", "Delta Prev Hour (%)"];
      rows = data.hourlyTable.map((h) => [
        h.timestamp,
        h.date,
        h.hour,
        h.cost,
        h.topService,
        h.deltaPrevPct,
      ]);
      filename = `cost-drilldown-${selectedRegion}-${selectedCustomer}-hourly-${days}d.csv`;
    }

    const csvContent = [headers.join(","), ...rows.map((r) => r.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(","))].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", filename);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Filtered Table Data
  const filteredRegions = useMemo(() => {
    if (!data?.regionsTable) return [];
    if (!search.trim()) return data.regionsTable;
    const q = search.toLowerCase();
    return data.regionsTable.filter(
      (r) => r.region.toLowerCase().includes(q) || r.regionName.toLowerCase().includes(q) || r.topCustomer.toLowerCase().includes(q)
    );
  }, [data?.regionsTable, search]);

  const filteredCustomers = useMemo(() => {
    if (!data?.customersTable) return [];
    if (!search.trim()) return data.customersTable;
    const q = search.toLowerCase();
    return data.customersTable.filter(
      (c) => c.customer.toLowerCase().includes(q) || c.topServices.some((s) => s.service.toLowerCase().includes(q))
    );
  }, [data?.customersTable, search]);

  const filteredHourly = useMemo(() => {
    if (!data?.hourlyTable) return [];
    if (!search.trim()) return data.hourlyTable;
    const q = search.toLowerCase();
    return data.hourlyTable.filter(
      (h) => h.timestamp.toLowerCase().includes(q) || h.topService.toLowerCase().includes(q)
    );
  }, [data?.hourlyTable, search]);

  return (
    <div className={cn("space-y-4", className)}>
      {/* Navigation Breadcrumbs & Controls */}
      <Card className="border-primary/20 bg-gradient-to-r from-card via-card to-primary/5">
        <CardHeader className="p-4 pb-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Breadcrumbs */}
            <div className="flex flex-wrap items-center gap-1.5 text-sm">
              <button
                type="button"
                onClick={goToRegions}
                className={cn(
                  "cursor-pointer flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors",
                  level === "region"
                    ? "bg-primary text-primary-foreground font-semibold shadow-sm"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                )}
              >
                <Globe className="h-4 w-4" />
                <span>All Regions</span>
              </button>

              {selectedRegion ? (
                <>
                  <ChevronRight className="h-4 w-4 text-muted-foreground" />
                  <button
                    type="button"
                    onClick={goToCustomers}
                    className={cn(
                      "cursor-pointer flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors",
                      level === "customer"
                        ? "bg-primary text-primary-foreground font-semibold shadow-sm"
                        : "text-muted-foreground hover:bg-muted hover:text-foreground"
                    )}
                  >
                    <Layers className="h-4 w-4" />
                    <span>{selectedRegion}</span>
                  </button>
                </>
              ) : null}

              {selectedCustomer ? (
                <>
                  <ChevronRight className="h-4 w-4 text-muted-foreground" />
                  <div className="flex items-center gap-1.5 rounded-md bg-primary text-primary-foreground px-2.5 py-1 font-semibold shadow-sm">
                    <Clock className="h-4 w-4" />
                    <span>{selectedCustomer} (Hourly)</span>
                  </div>
                </>
              ) : null}
            </div>

            {/* Time Range & Action Buttons */}
            <div className="flex flex-wrap items-center gap-1.5">
              <TimePicker size="sm" />

              <div className="hidden sm:flex items-center rounded-lg border bg-background p-0.5 text-xs">
                {DAY_OPTIONS.slice(0, 4).map((opt) => (
                  <button
                    key={opt.days}
                    type="button"
                    onClick={() => {
                      globalTime.setRange(`${opt.days}d` as Parameters<typeof globalTime.setRange>[0]);
                    }}
                    className={cn(
                      "cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors",
                      days === opt.days && !customFrom
                        ? "bg-primary text-primary-foreground font-semibold"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {level !== "region" ? (
                <button
                  type="button"
                  onClick={level === "hourly" ? goToCustomers : goToRegions}
                  className="cursor-pointer inline-flex items-center gap-1 rounded-md border bg-background px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-muted"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>Up Level</span>
                </button>
              ) : null}

              <button
                type="button"
                onClick={exportCsv}
                disabled={loading || !data}
                className="cursor-pointer inline-flex items-center gap-1 rounded-md border bg-background px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-muted disabled:opacity-50"
                title="Export Data Table to CSV"
              >
                <Download className="h-3.5 w-3.5" />
                <span>CSV</span>
              </button>

              <button
                type="button"
                onClick={loadData}
                disabled={loading}
                className="cursor-pointer inline-flex items-center gap-1 rounded-md border bg-background px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-muted disabled:opacity-50"
              >
                <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
                <span>Refresh</span>
              </button>
            </div>
          </div>
        </CardHeader>
      </Card>

      {/* Summary KPI Metric Cards */}
      {data?.summary ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Card className="p-3 bg-card/60 backdrop-blur">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              {level === "region" ? "Global Fleet Spend" : level === "customer" ? `${selectedRegion} Spend` : `${selectedCustomer} Spend`}
            </p>
            <p className="mt-1 text-2xl font-bold tracking-tight text-foreground font-mono">
              {fmtCurrency(data.summary.totalSpend)}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Across {days} day{days > 1 ? "s" : ""} horizon
            </p>
          </Card>

          <Card className="p-3 bg-card/60 backdrop-blur">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              {level === "region" ? "Active Regions" : level === "customer" ? "Customers in Region" : "Region Scope"}
            </p>
            <p className="mt-1 text-2xl font-bold tracking-tight text-foreground font-mono">
              {level === "region" ? data.summary.activeRegions : level === "customer" ? data.summary.activeCustomers : selectedRegion}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {level === "region" ? `${data.summary.activeCustomers} mapped customers` : "Direct AWS footprint"}
            </p>
          </Card>

          <Card className="p-3 bg-card/60 backdrop-blur">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Active Cloud Assets
            </p>
            <p className="mt-1 text-2xl font-bold tracking-tight text-foreground font-mono">
              {fmtCompact(data.summary.activeAssets)}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              EC2, RDS, S3, ELB, Lambda
            </p>
          </Card>

          <Card className="p-3 bg-card/60 backdrop-blur">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Hourly Run Rate
            </p>
            <p className="mt-1 text-2xl font-bold tracking-tight text-foreground font-mono">
              {fmtCurrency(data.summary.hourlyAvg)}
              <span className="text-xs font-normal text-muted-foreground">/hr</span>
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              ≈ {fmtCurrency(data.summary.hourlyAvg * 24)}/day
            </p>
          </Card>

          <Card className="p-3 bg-card/60 backdrop-blur">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Peak Hourly Cost
            </p>
            <p className="mt-1 text-2xl font-bold tracking-tight text-foreground font-mono">
              {fmtCurrency(data.summary.peakHourlyCost)}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground truncate" title={data.summary.peakTimestamp}>
              {data.summary.peakTimestamp ? data.summary.peakTimestamp.slice(0, 16) : "—"}
            </p>
          </Card>
        </div>
      ) : null}

      {/* Timeseries Chart Card */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="text-base font-semibold flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-primary" />
                {level === "region"
                  ? "Cost by Region (Timeseries)"
                  : level === "customer"
                  ? `Customer Cost Breakdown in ${selectedRegion} (Timeseries)`
                  : `Hourly Cost for ${selectedCustomer} in ${selectedRegion}`}
              </CardTitle>
              <CardDescription className="text-xs">
                {level === "region"
                  ? "Toggle individual regions below to compare or focus on a single region."
                  : level === "customer"
                  ? `Toggle customers in ${selectedRegion} to compare spend trends.`
                  : `Hour-by-hour cost trend for ${selectedCustomer}.`}
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              {/* Granularity toggle: Hourly / Daily */}
              <div className="flex items-center rounded-lg border bg-muted/40 p-0.5 text-xs">
                {([
                  { key: "auto", label: "Auto" },
                  { key: "hourly", label: "Hourly" },
                  { key: "daily", label: "Daily" },
                ] as const).map((g) => (
                  <button
                    key={g.key}
                    type="button"
                    onClick={() => setGranularity(g.key)}
                    className={cn(
                      "cursor-pointer rounded px-2 py-1 font-medium transition-all",
                      granularity === g.key
                        ? "bg-background text-foreground shadow-sm font-semibold"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                    title={
                      g.key === "hourly"
                        ? "Hourly buckets (Cost Explorer ledger is daily-grain; hourly shows one point per day at 00:00 UTC)"
                        : g.key === "daily"
                        ? "Daily buckets"
                        : "Auto: hourly for windows ≤ 14 days, daily beyond"
                    }
                  >
                    {g.label}
                  </button>
                ))}
              </div>

              {/* Line vs Area toggle */}
              <div className="flex items-center rounded-lg border bg-muted/40 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setChartType("line")}
                  className={cn(
                    "cursor-pointer rounded px-2.5 py-1 font-medium transition-all",
                    chartType === "line"
                      ? "bg-background text-foreground shadow-sm font-semibold"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  Plain Lines
                </button>
                <button
                  type="button"
                  onClick={() => setChartType("area")}
                  className={cn(
                    "cursor-pointer rounded px-2.5 py-1 font-medium transition-all",
                    chartType === "area"
                      ? "bg-background text-foreground shadow-sm font-semibold"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  Area
                </button>
              </div>

              <Badge variant="outline" className="font-mono text-xs hidden sm:inline-flex">
                {level === "region" ? "Level 1: Region" : level === "customer" ? "Level 2: Customer" : "Level 3: Hourly"}
              </Badge>
            </div>
          </div>

          {/* Region / Series Toggle Selection Pills */}
          {data?.seriesKeys && data.seriesKeys.length > 0 ? (
            <div className="pt-2 border-t mt-2 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-medium text-muted-foreground">
                  Select {level === "region" ? "Regions" : level === "customer" ? "Customers" : "Services"} to display:
                </span>
                <div className="flex items-center gap-1.5 text-[11px]">
                  <button
                    type="button"
                    onClick={selectAllKeys}
                    className="cursor-pointer font-medium text-primary hover:underline"
                  >
                    Select All
                  </button>
                  <span className="text-muted-foreground">·</span>
                  <button
                    type="button"
                    onClick={() => selectTopN(3)}
                    className="cursor-pointer font-medium text-primary hover:underline"
                  >
                    Top 3
                  </button>
                  <span className="text-muted-foreground">·</span>
                  <button
                    type="button"
                    onClick={() => selectTopN(5)}
                    className="cursor-pointer font-medium text-primary hover:underline"
                  >
                    Top 5
                  </button>
                </div>
              </div>

              {/* Toggle Chips */}
              <div className="flex flex-wrap gap-1.5">
                {data.seriesKeys.map((sk) => {
                  const isSelected = selectedKeys.includes(sk.key);
                  return (
                    <div
                      key={sk.key}
                      className={cn(
                        "inline-flex items-center rounded-md border text-xs transition-all overflow-hidden",
                        isSelected
                          ? "bg-card border-primary/40 shadow-sm text-foreground font-medium"
                          : "bg-muted/30 border-border text-muted-foreground/60 opacity-60 hover:opacity-100"
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => toggleKey(sk.key)}
                        className="cursor-pointer flex items-center gap-1.5 px-2.5 py-1 hover:bg-muted/50"
                        title={isSelected ? `Click to hide ${sk.label}` : `Click to show ${sk.label}`}
                      >
                        <span
                          className={cn("h-2.5 w-2.5 rounded-full shrink-0 transition-transform", isSelected ? "scale-100" : "scale-75 opacity-40")}
                          style={{ backgroundColor: sk.color }}
                        />
                        <span className="truncate max-w-[160px]">{sk.label}</span>
                        <span className="font-mono text-[10px] text-muted-foreground/80">
                          {fmtCurrencyCompact(sk.totalCost)}
                        </span>
                      </button>

                      {/* Single Focus "Only" button */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          selectOnlyKey(sk.key);
                        }}
                        className="cursor-pointer border-l px-1.5 py-1 text-[10px] text-muted-foreground hover:bg-primary/10 hover:text-primary transition-colors"
                        title={`Show ONLY ${sk.label}`}
                      >
                        only
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </CardHeader>

        <CardContent>
          {loading && !data ? (
            <LoadingChart height={300} label="Fetching AWS Cost Explorer drilldown series…" />
          ) : data?.timeseries && data.timeseries.length > 0 ? (
            <div className="h-[300px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                {chartType === "line" ? (
                  <LineChart data={data.timeseries} margin={{ top: 10, right: 16, left: -6, bottom: 0 }}>
                    <CartesianGrid
                      stroke="currentColor"
                      strokeOpacity={0.15}
                      strokeWidth={1}
                      vertical
                      horizontal
                    />
                    <XAxis
                      dataKey="time"
                      tickFormatter={(v: string) => (v.length > 10 ? v.slice(5, 16) : v.slice(5))}
                      stroke="currentColor"
                      className="text-[11px] text-muted-foreground"
                      dy={5}
                    />
                    <YAxis
                      tickFormatter={(v: number) => fmtCurrencyCompact(v)}
                      stroke="currentColor"
                      className="text-[11px] text-muted-foreground"
                    />
                    <Tooltip
                      content={({ active, payload, label }) => {
                        if (!active || !payload || !payload.length) return null;
                        const visiblePayload = payload.filter((p) => selectedKeys.includes(String(p.dataKey)));
                        const totalVal = visiblePayload.reduce((sum, p) => sum + (Number(p.value) || 0), 0);
                        return (
                          <div className="rounded-lg border bg-background/95 p-3 shadow-xl backdrop-blur text-xs space-y-1.5 min-w-[200px]">
                            <p className="font-semibold text-foreground border-b pb-1 font-mono">{label}</p>
                            <div className="flex justify-between items-center font-bold text-foreground py-0.5">
                              <span>Selected Total</span>
                              <span className="font-mono">{fmtCurrency(totalVal)}</span>
                            </div>
                            <div className="space-y-1 max-h-[220px] overflow-y-auto pt-1 border-t">
                              {visiblePayload
                                .filter((p) => Number(p.value) > 0)
                                .sort((a, b) => (Number(b.value) || 0) - (Number(a.value) || 0))
                                .map((p) => {
                                  const sk = data.seriesKeys.find((k) => k.key === p.dataKey);
                                  const share = totalVal > 0 ? (Number(p.value) / totalVal) * 100 : 0;
                                  return (
                                    <div key={p.dataKey} className="flex items-center justify-between gap-3 text-muted-foreground">
                                      <div className="flex items-center gap-1.5 truncate">
                                        <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: p.color }} />
                                        <span className="truncate">{sk?.label || p.dataKey}</span>
                                      </div>
                                      <div className="flex items-center gap-1.5 font-mono shrink-0">
                                        <span>{fmtCurrency(Number(p.value))}</span>
                                        <span className="text-[10px] text-muted-foreground/70">({share.toFixed(0)}%)</span>
                                      </div>
                                    </div>
                                  );
                                })}
                            </div>
                          </div>
                        );
                      }}
                    />
                    {(data.seriesKeys || [])
                      .filter((sk) => selectedKeys.includes(sk.key))
                      .map((sk) => (
                        <Line
                          key={sk.key}
                          type="monotone"
                          dataKey={sk.key}
                          name={sk.key}
                          stroke={sk.color}
                          strokeWidth={selectedKeys.length === 1 ? 2.5 : 2}
                          dot={days <= 7}
                          activeDot={{ r: 5 }}
                          isAnimationActive
                          animationDuration={400}
                        />
                      ))}
                  </LineChart>
                ) : (
                  <AreaChart data={data.timeseries} margin={{ top: 10, right: 16, left: -6, bottom: 0 }}>
                    <defs>
                      {(data.seriesKeys || []).map((sk) => (
                        <linearGradient key={sk.key} id={`grad-${sk.key.replace(/[^a-z0-9]/gi, "-")}`} x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor={sk.color} stopOpacity={0.7} />
                          <stop offset="95%" stopColor={sk.color} stopOpacity={0.05} />
                        </linearGradient>
                      ))}
                    </defs>
                    <CartesianGrid
                      stroke="currentColor"
                      strokeOpacity={0.15}
                      strokeWidth={1}
                      vertical
                      horizontal
                    />
                    <XAxis
                      dataKey="time"
                      tickFormatter={(v: string) => (v.length > 10 ? v.slice(5, 16) : v.slice(5))}
                      stroke="currentColor"
                      className="text-[11px] text-muted-foreground"
                      dy={5}
                    />
                    <YAxis
                      tickFormatter={(v: number) => fmtCurrencyCompact(v)}
                      stroke="currentColor"
                      className="text-[11px] text-muted-foreground"
                    />
                    <Tooltip
                      content={({ active, payload, label }) => {
                        if (!active || !payload || !payload.length) return null;
                        const visiblePayload = payload.filter((p) => selectedKeys.includes(String(p.dataKey)));
                        const totalVal = visiblePayload.reduce((sum, p) => sum + (Number(p.value) || 0), 0);
                        return (
                          <div className="rounded-lg border bg-background/95 p-3 shadow-xl backdrop-blur text-xs space-y-1.5 min-w-[200px]">
                            <p className="font-semibold text-foreground border-b pb-1 font-mono">{label}</p>
                            <div className="flex justify-between items-center font-bold text-foreground py-0.5">
                              <span>Selected Total</span>
                              <span className="font-mono">{fmtCurrency(totalVal)}</span>
                            </div>
                            <div className="space-y-1 max-h-[220px] overflow-y-auto pt-1 border-t">
                              {visiblePayload
                                .filter((p) => Number(p.value) > 0)
                                .sort((a, b) => (Number(b.value) || 0) - (Number(a.value) || 0))
                                .map((p) => {
                                  const sk = data.seriesKeys.find((k) => k.key === p.dataKey);
                                  const share = totalVal > 0 ? (Number(p.value) / totalVal) * 100 : 0;
                                  return (
                                    <div key={p.dataKey} className="flex items-center justify-between gap-3 text-muted-foreground">
                                      <div className="flex items-center gap-1.5 truncate">
                                        <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: p.color }} />
                                        <span className="truncate">{sk?.label || p.dataKey}</span>
                                      </div>
                                      <div className="flex items-center gap-1.5 font-mono shrink-0">
                                        <span>{fmtCurrency(Number(p.value))}</span>
                                        <span className="text-[10px] text-muted-foreground/70">({share.toFixed(0)}%)</span>
                                      </div>
                                    </div>
                                  );
                                })}
                            </div>
                          </div>
                        );
                      }}
                    />
                    {(data.seriesKeys || [])
                      .filter((sk) => selectedKeys.includes(sk.key))
                      .map((sk) => (
                        <Area
                          key={sk.key}
                          type="monotone"
                          dataKey={sk.key}
                          name={sk.key}
                          stackId="1"
                          stroke={sk.color}
                          strokeWidth={1.5}
                          fill={`url(#grad-${sk.key.replace(/[^a-z0-9]/gi, "-")})`}
                        />
                      ))}
                  </AreaChart>
                )}
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="py-12 text-center text-sm text-muted-foreground">
              No timeseries data recorded for the selected window.
            </div>
          )}
        </CardContent>
      </Card>

      {/* Asset Legend — what assets make up this region and which have scaled */}
      {level === "customer" && data?.assetLegend && data.assetLegend.length > 0 ? (
        <Card>
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-base font-semibold flex items-center gap-2">
                  <Server className="h-4 w-4 text-primary" />
                  Asset Legend — {selectedRegion} fleets
                </CardTitle>
                <CardDescription className="text-xs">
                  Auto Scaling Groups behind this region's cost. Trend = daily-average cost growth, second half vs first
                  half of the selected window.
                </CardDescription>
              </div>
              <div className="flex items-center gap-2 text-[11px]">
                <Badge variant="destructive" className="gap-1 text-[10px] font-semibold">
                  <ArrowUp className="h-3 w-3" /> scaled up
                </Badge>
                <Badge variant="outline" className="gap-1 text-[10px] font-semibold text-emerald-600 border-emerald-500/40">
                  <ArrowDown className="h-3 w-3" /> scaled down
                </Badge>
                <Badge variant="secondary" className="text-[10px] font-semibold">
                  → steady
                </Badge>
              </div>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b bg-muted/30 text-left text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    <th className="px-4 py-2">ASG / Fleet</th>
                    <th className="px-4 py-2">Customer</th>
                    <th className="px-4 py-2">Service</th>
                    <th className="px-4 py-2 text-right">Instances</th>
                    <th className="px-4 py-2">Instance Types</th>
                    <th className="px-4 py-2 text-right">Est. Spend</th>
                    <th className="px-4 py-2 text-right">Cost Trend</th>
                    <th className="px-4 py-2 text-center">Scale</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {data.assetLegend.slice(0, 25).map((a, i) => (
                    <tr key={i} className="transition-colors hover:bg-muted/30">
                      <td className="max-w-[240px] px-4 py-2">
                        <span className="flex items-center gap-1.5 font-mono font-semibold text-foreground">
                          <Layers className="h-3.5 w-3.5 text-primary shrink-0" />
                          <span className="truncate" title={a.asgName}>{a.asgName}</span>
                        </span>
                      </td>
                      <td className="px-4 py-2">
                        <Badge variant="secondary" className="text-[10px] font-semibold">{a.customer}</Badge>
                      </td>
                      <td className="px-4 py-2 text-muted-foreground">{a.service}</td>
                      <td className="px-4 py-2 text-right font-mono font-bold text-foreground">{a.instanceCount}</td>
                      <td className="px-4 py-2">
                        <div className="flex flex-wrap gap-1">
                          {a.instanceTypes.slice(0, 3).map((t) => (
                            <Badge key={t} variant="outline" className="px-1.5 py-0 text-[10px] font-mono">{t}</Badge>
                          ))}
                        </div>
                      </td>
                      <td className="px-4 py-2 text-right font-mono font-semibold text-foreground">
                        {fmtCurrency(a.monthlySpend)}
                        <span className="block text-[10px] text-muted-foreground/80 font-normal">/mo</span>
                      </td>
                      <td
                        className={cn(
                          "px-4 py-2 text-right font-mono font-semibold",
                          a.trendPct > 8 ? "text-red-600" : a.trendPct < -8 ? "text-emerald-600" : "text-muted-foreground"
                        )}
                      >
                        {a.trendPct > 0 ? "+" : ""}
                        {a.trendPct}%
                      </td>
                      <td className="px-4 py-2 text-center">
                        {a.scaled === "up" ? (
                          <Badge variant="destructive" className="gap-0.5 text-[10px] font-semibold">
                            <ArrowUp className="h-3 w-3" /> up
                          </Badge>
                        ) : a.scaled === "down" ? (
                          <Badge variant="outline" className="gap-0.5 border-emerald-500/40 text-[10px] font-semibold text-emerald-600">
                            <ArrowDown className="h-3 w-3" /> down
                          </Badge>
                        ) : (
                          <Badge variant="secondary" className="text-[10px] font-semibold">steady</Badge>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {data.assetLegend.length > 25 ? (
                <p className="px-4 py-2 text-[11px] text-muted-foreground">
                  Showing top 25 of {data.assetLegend.length} fleets by spend.
                </p>
              ) : null}
            </div>
          </CardContent>
        </Card>
      ) : null}

      {/* Interactive Data Table Card */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="text-base font-semibold">
                {level === "region"
                  ? "Region Breakdown Ledger"
                  : level === "customer"
                  ? `Customers in ${selectedRegion}`
                  : `Hourly Cost Ledger for ${selectedCustomer} in ${selectedRegion}`}
              </CardTitle>
              <CardDescription className="text-xs">
                {level === "region"
                  ? "Click any region row to drill down into customer allocations."
                  : level === "customer"
                  ? "Click any customer row to drill down into the hourly cost ledger."
                  : "Every hourly bucket with AWS service breakdown and delta."}
              </CardDescription>
            </div>

            {/* Search Filter */}
            <div className="relative w-64">
              <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                type="text"
                placeholder={
                  level === "region"
                    ? "Filter regions or customers…"
                    : level === "customer"
                    ? "Filter customers or services…"
                    : "Filter timestamps or services…"
                }
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="h-8 pl-8 text-xs font-mono"
              />
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            {/* Level 1: Region Table */}
            {level === "region" ? (
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b bg-muted/30 text-left text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    <th className="px-4 py-2.5">Region</th>
                    <th className="px-4 py-2.5">Region Name</th>
                    <th className="px-4 py-2.5 text-right">Total Spend</th>
                    <th className="px-4 py-2.5 text-right">Share %</th>
                    <th className="px-4 py-2.5 text-right">Customers</th>
                    <th className="px-4 py-2.5 text-right">Assets</th>
                    <th className="px-4 py-2.5">Top Customer</th>
                    <th className="px-4 py-2.5 text-right">$/Hour</th>
                    <th className="px-4 py-2.5 text-center">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {filteredRegions.length > 0 ? (
                    filteredRegions.map((r) => (
                      <tr
                        key={r.region}
                        onClick={() => drillIntoRegion(r.region)}
                        className="cursor-pointer transition-colors hover:bg-primary/5 group"
                      >
                        <td className="px-4 py-2.5 font-mono font-semibold text-foreground flex items-center gap-1.5">
                          <Globe className="h-3.5 w-3.5 text-primary shrink-0" />
                          <span>{r.region}</span>
                        </td>
                        <td className="px-4 py-2.5 text-muted-foreground">{r.regionName}</td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold text-foreground">
                          {fmtCurrency(r.totalCost)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono">
                          <Badge variant="secondary" className="font-mono text-[11px]">
                            {fmtPct(r.sharePct)}
                          </Badge>
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono font-medium">{r.customerCount}</td>
                        <td className="px-4 py-2.5 text-right font-mono text-muted-foreground">{fmtCompact(r.assetCount)}</td>
                        <td className="px-4 py-2.5 font-medium text-foreground">{r.topCustomer}</td>
                        <td className="px-4 py-2.5 text-right font-mono text-muted-foreground">
                          {fmtCurrency(r.hourlyAvg)}
                        </td>
                        <td className="px-4 py-2.5 text-center">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              drillIntoRegion(r.region);
                            }}
                            className="cursor-pointer inline-flex items-center gap-1 rounded bg-primary/10 px-2 py-1 text-[11px] font-medium text-primary transition-colors group-hover:bg-primary group-hover:text-primary-foreground"
                          >
                            <span>Drill In</span>
                            <ArrowRight className="h-3 w-3" />
                          </button>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={9} className="px-4 py-8 text-center text-muted-foreground">
                        {loading ? "Loading regions…" : "No matching regions found."}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            ) : null}

            {/* Level 2: Customer Table */}
            {level === "customer" ? (
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b bg-muted/30 text-left text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    <th className="px-4 py-2.5">Customer</th>
                    <th className="px-4 py-2.5">Region</th>
                    <th className="px-4 py-2.5 text-right">Attributed Spend</th>
                    <th className="px-4 py-2.5 text-right">Share of Region</th>
                    <th className="px-4 py-2.5 text-right">Assets</th>
                    <th className="px-4 py-2.5 text-right">$/Hour</th>
                    <th className="px-4 py-2.5">Top AWS Services</th>
                    <th className="px-4 py-2.5 text-center">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {filteredCustomers.length > 0 ? (
                    filteredCustomers.map((c) => (
                      <tr
                        key={c.customer}
                        onClick={() => drillIntoCustomer(c.customer)}
                        className="cursor-pointer transition-colors hover:bg-primary/5 group"
                      >
                        <td className="px-4 py-2.5 font-semibold text-foreground flex items-center gap-1.5">
                          <Users className="h-3.5 w-3.5 text-primary shrink-0" />
                          <span>{c.customer}</span>
                        </td>
                        <td className="px-4 py-2.5 font-mono text-muted-foreground">{c.region}</td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold text-foreground">
                          {fmtCurrency(c.totalCost)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono">
                          <Badge variant="secondary" className="font-mono text-[11px]">
                            {fmtPct(c.sharePct)}
                          </Badge>
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono text-muted-foreground">{c.assetCount}</td>
                        <td className="px-4 py-2.5 text-right font-mono text-muted-foreground">
                          {fmtCurrency(c.hourlyAvg)}
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="flex flex-wrap gap-1">
                            {c.topServices.slice(0, 3).map((s) => (
                              <Badge key={s.service} variant="outline" className="text-[10px] px-1.5 py-0">
                                {s.service.replace("Amazon", "").replace("AWS", "")}: {fmtCurrencyCompact(s.cost)}
                              </Badge>
                            ))}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-center">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              drillIntoCustomer(c.customer);
                            }}
                            className="cursor-pointer inline-flex items-center gap-1 rounded bg-primary/10 px-2 py-1 text-[11px] font-medium text-primary transition-colors group-hover:bg-primary group-hover:text-primary-foreground"
                          >
                            <span>Hourly</span>
                            <ArrowRight className="h-3 w-3" />
                          </button>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-muted-foreground">
                        {loading ? "Loading customers…" : "No matching customers found in this region."}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            ) : null}

            {/* Level 3: Hourly Table */}
            {level === "hourly" ? (
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b bg-muted/30 text-left text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    <th className="px-4 py-2.5">Timestamp (UTC)</th>
                    <th className="px-4 py-2.5">Date</th>
                    <th className="px-4 py-2.5 text-center">Hour</th>
                    <th className="px-4 py-2.5 text-right">Cost ($)</th>
                    <th className="px-4 py-2.5">Top Service</th>
                    <th className="px-4 py-2.5">Service Breakdown</th>
                    <th className="px-4 py-2.5 text-right">Delta (vs Prev)</th>
                  </tr>
                </thead>
                <tbody className="divide-y font-mono">
                  {filteredHourly.length > 0 ? (
                    filteredHourly.map((h) => (
                      <tr key={h.timestamp} className="hover:bg-muted/30">
                        <td className="px-4 py-2 font-semibold text-foreground flex items-center gap-1.5">
                          <Clock className="h-3 w-3 text-muted-foreground shrink-0" />
                          <span>{h.timestamp}</span>
                        </td>
                        <td className="px-4 py-2 text-muted-foreground">{h.date}</td>
                        <td className="px-4 py-2 text-center text-muted-foreground">{String(h.hour).padStart(2, "0")}:00</td>
                        <td className="px-4 py-2 text-right font-bold text-foreground">
                          {fmtCurrency(h.cost)}
                        </td>
                        <td className="px-4 py-2 font-sans font-medium text-foreground">{h.topService}</td>
                        <td className="px-4 py-2 font-sans">
                          <div className="flex flex-wrap gap-1">
                            {h.serviceBreakdown.slice(0, 3).map((s) => (
                              <Badge key={s.service} variant="outline" className="text-[10px] px-1 py-0 font-mono">
                                {s.service.replace("Amazon", "").replace("AWS", "").trim()}: {fmtCurrency(s.cost)}
                              </Badge>
                            ))}
                          </div>
                        </td>
                        <td className="px-4 py-2 text-right">
                          <Badge
                            variant={h.deltaPrevPct > 5 ? "destructive" : h.deltaPrevPct < -5 ? "secondary" : "outline"}
                            className="text-[10px] font-mono"
                          >
                            {h.deltaPrevPct > 0 ? `+${h.deltaPrevPct}%` : `${h.deltaPrevPct}%`}
                          </Badge>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-muted-foreground font-sans">
                        {loading ? "Loading hourly ledger…" : "No matching hourly records found."}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            ) : null}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
