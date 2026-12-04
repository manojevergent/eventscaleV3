"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Cloud, Database, RefreshCw, Search, Server } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MetricCard } from "@/components/metric-card";
import { BarsChart, DonutChart, LoadingChart } from "@/components/charts";
import { fmtCurrency, fmtCurrencyCompact, fmtDateTime } from "@/lib/format";
import { useSelectedAccount } from "@/lib/use-account";
import { cn } from "@/lib/utils";

interface Asset {
  id: string;
  accountId: string;
  provider: string;
  service: string;
  resourceId: string;
  region: string;
  name: string;
  resourceType: string;
  metadata: Record<string, unknown>;
  estMonthlyCost: number;
  discoveredAt: string;
}

interface InfraData {
  totalAssets: number;
  estMonthlyCost: number;
  byService: Array<{ key: string; count: number }>;
  byProvider: Array<{ key: string; count: number }>;
  byRegion: Array<{ key: string; count: number }>;
  assets: Asset[];
}

interface HourlyResource {
  resourceId: string;
  name: string;
  service: string;
  region: string;
  estMonthlyCost: number;
  total: number;
  hourly: Array<{ time: string; value: number }>;
}

export default function InfrastructurePage() {
  const { accountId } = useSelectedAccount();
  const [data, setData] = useState<InfraData | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [serviceFilter, setServiceFilter] = useState("all");
  const [scanning, setScanning] = useState(false);
  const [drilldown, setDrilldown] = useState<Asset | null>(null);
  const [drillHourly, setDrillHourly] = useState<HourlyResource | null>(null);
  const [drillLoading, setDrillLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const q = accountId ? "?accountId=" + encodeURIComponent(accountId) : "";
    try {
      const res = await fetch("/api/infrastructure" + q);
      setData(await res.json());
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [accountId]);

  useEffect(() => {
    load();
  }, [load]);

  const filtered = useMemo(() => {
    if (!data) return [];
    let list = data.assets;
    if (serviceFilter !== "all") list = list.filter((a) => a.service === serviceFilter);
    if (query) {
      const q = query.toLowerCase();
      list = list.filter((a) => a.name.toLowerCase().includes(q) || a.resourceId.toLowerCase().includes(q) || a.region.toLowerCase().includes(q));
    }
    return list;
  }, [data, serviceFilter, query]);

  async function scan() {
    setScanning(true);
    try {
      const res = await fetch("/api/scrape", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(accountId ? { accountId } : { all: true }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Scan failed");
      const s = json.summary || (json.results || [])[0];
      const costErr = s?.costError as string | undefined;
      if (costErr) {
        toast.warning("Cost sync failed", { description: costErr, duration: 10000 });
      } else {
        toast.success("Scan complete", {
          description: s ? `${s.assets} assets discovered across ${s.services} services` : "Scan complete",
        });
      }
      load();
    } catch (e: unknown) {
      toast.error("Scan failed", { description: e instanceof Error ? e.message : "Unknown error" });
    } finally {
      setScanning(false);
    }
  }

  async function openDrilldown(asset: Asset) {
    setDrilldown(asset);
    setDrillHourly(null);
    setDrillLoading(true);
    try {
      const res = await fetch(`/api/cost/resources?service=${encodeURIComponent(asset.service)}&hours=48&accountId=${encodeURIComponent(asset.accountId)}`);
      const json = await res.json();
      const found = (json.resources || []).find((r: HourlyResource) => r.resourceId === asset.resourceId);
      setDrillHourly(found || null);
    } catch {
      setDrillHourly(null);
    } finally {
      setDrillLoading(false);
    }
  }

  const services = useMemo(() => (data ? ["all", ...data.byService.map((s) => s.key)] : ["all"]), [data]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Infrastructure Assets</h1>
          <p className="text-sm text-muted-foreground">
            Discovered AWS / GCP / New Relic resources with hourly cost drill-down
          </p>
        </div>
        <Button onClick={scan} disabled={scanning}>
          <RefreshCw className={scanning ? "h-4 w-4 animate-spin" : "h-4 w-4"} /> {scanning ? "Scanning…" : "Scan accounts"}
        </Button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard title="Assets discovered" value={data ? String(data.totalAssets) : "—"} delta={null} sub="last inventory scan" icon={Server} iconClass="bg-blue-500/10 text-blue-600" />
        <MetricCard title="Est. monthly cost" value={fmtCurrencyCompact(data?.estMonthlyCost || 0)} delta={null} sub="on-demand list pricing" icon={Cloud} iconClass="bg-amber-500/10 text-amber-600" />
        <MetricCard title="Providers" value={data ? String(data.byProvider.length) : "—"} delta={null} sub={data ? data.byProvider.map((p) => p.key).join(", ") : ""} icon={Database} iconClass="bg-violet-500/10 text-violet-600" />
        <MetricCard title="Regions" value={data ? String(data.byRegion.length) : "—"} delta={null} sub="deployment footprint" icon={Server} iconClass="bg-emerald-500/10 text-emerald-600" />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="pb-2">
            <CardTitle>By service</CardTitle>
            <CardDescription>Asset count per cloud service</CardDescription>
          </CardHeader>
          <CardContent>
            {loading ? (
              <LoadingChart />
            ) : (
              <BarsChart data={(data?.byService || []).map((s) => ({ name: s.key, value: s.count }))} xKey="name" yKey="value" name="Assets" height={260} />
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle>By region</CardTitle>
            <CardDescription>Geographic distribution</CardDescription>
          </CardHeader>
          <CardContent>
            {loading ? (
              <LoadingChart />
            ) : (
              <DonutChart data={(data?.byRegion || []).map((r) => ({ name: r.key, value: r.count }))} />
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex flex-col gap-3 space-y-0 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle>Inventory</CardTitle>
            <CardDescription>{filtered.length} of {data?.totalAssets || 0} assets</CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name, id, region…" className="w-60 pl-8" />
            </div>
            <select value={serviceFilter} onChange={(e) => setServiceFilter(e.target.value)} className="h-10 rounded-md border border-input bg-background px-3 text-sm">
              {services.map((s) => (
                <option key={s} value={s}>
                  {s === "all" ? "All services" : s}
                </option>
              ))}
            </select>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {loading ? (
            <LoadingChart height={220} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                    <th className="px-4 py-2 font-medium">Name</th>
                    <th className="px-4 py-2 font-medium">Service</th>
                    <th className="px-4 py-2 font-medium">Type</th>
                    <th className="px-4 py-2 font-medium">Region</th>
                    <th className="px-4 py-2 font-medium">Provider</th>
                    <th className="px-4 py-2 text-right font-medium">Est. cost/mo</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((a) => (
                    <tr
                      key={a.id}
                      onClick={() => openDrilldown(a)}
                      className="cursor-pointer border-b transition-colors hover:bg-muted/50"
                    >
                      <td className="max-w-[240px] truncate px-4 py-2 font-medium">{a.name}</td>
                      <td className="px-4 py-2 text-muted-foreground">{a.service}</td>
                      <td className="px-4 py-2"><Badge variant="outline">{a.resourceType}</Badge></td>
                      <td className="px-4 py-2 text-muted-foreground">{a.region}</td>
                      <td className="px-4 py-2"><Badge variant="secondary">{a.provider}</Badge></td>
                      <td className="px-4 py-2 text-right font-semibold">{fmtCurrency(a.estMonthlyCost)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {filtered.length === 0 ? (
                <p className="py-10 text-center text-sm text-muted-foreground">No assets match. Run a scan to discover resources.</p>
              ) : null}
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={!!drilldown} onOpenChange={(open) => !open && setDrilldown(null)}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          {drilldown ? (
            <div className="space-y-4">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2 text-base">
                  <span className="flex h-7 w-7 items-center justify-center rounded-md bg-primary/10 text-primary">
                    <Cloud className="h-4 w-4" />
                  </span>
                  <span className="truncate">{drilldown.name}</span>
                </DialogTitle>
                <DialogDescription className="text-xs">
                  {drilldown.service} · {drilldown.resourceType} · {drilldown.region} · discovered {fmtDateTime(drilldown.discoveredAt)}
                </DialogDescription>
              </DialogHeader>

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Stat label="Est. cost/mo" value={fmtCurrency(drilldown.estMonthlyCost)} />
                <Stat label="Resource ID" value={drilldown.resourceId} isMono />
                <Stat label="Provider" value={drilldown.provider.toUpperCase()} />
                <Stat label="Account" value={drilldown.accountId} isMono />
              </div>

              {Object.keys(drilldown.metadata || {}).length > 0 ? (
                <div>
                  <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Metadata</p>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {Object.entries(drilldown.metadata).map(([k, v]) => (
                      <div key={k} className="rounded-md border bg-muted/20 px-2.5 py-1.5">
                        <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{k}</p>
                        <p className="truncate text-xs font-medium font-mono">{formatMeta(v)}</p>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Hourly cost (48h)</p>
                  {drillHourly?.hourly?.length ? (
                    <span className="text-[11px] font-mono text-muted-foreground">
                      48h Total: <strong className="text-foreground font-semibold">{fmtCurrency(drillHourly.hourly.reduce((s, h) => s + h.value, 0))}</strong>
                    </span>
                  ) : null}
                </div>
                {drillLoading ? (
                  <LoadingChart height={180} />
                ) : drillHourly && drillHourly.hourly.length > 0 ? (
                  <div className="rounded-lg border bg-card p-3">
                    <BarsChart
                      data={drillHourly.hourly.map((h) => {
                        const dt = new Date(h.time);
                        return {
                          time: dt.toLocaleDateString("en-US", { month: "short", day: "numeric" }) + " " + dt.toLocaleTimeString("en-US", { hour: "numeric", hour12: true }),
                          value: h.value,
                        };
                      })}
                      xKey="time"
                      yKey="value"
                      name="Cost"
                      height={180}
                      format={fmtCurrencyCompact}
                    />
                  </div>
                ) : (
                  <p className="py-8 text-center text-xs text-muted-foreground">No hourly cost recorded for this resource yet.</p>
                )}
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Stat({ label, value, isMono = false }: { label: string; value: string; isMono?: boolean }) {
  return (
    <div className="rounded-lg border p-2.5 bg-card">
      <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={cn("mt-0.5 truncate text-xs font-semibold text-foreground", isMono && "font-mono")} title={value}>
        {value}
      </p>
    </div>
  );
}

function formatMeta(v: unknown): string {
  if (v == null) return "—";
  if (typeof v === "object") return JSON.stringify(v);
  if (typeof v === "number" && v % 1 !== 0) return v.toFixed(2);
  return String(v);
}
