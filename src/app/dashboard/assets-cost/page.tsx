"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Box, Cloud, Download, Eye, Gauge, Server } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MetricCard } from "@/components/metric-card";
import { AwsServiceIcon, AwsServiceLabel, ProviderIcon, resolveAwsService } from "@/components/aws-service-icon";
import { BarsChart, DonutChart, LoadingChart, TrendChart } from "@/components/charts";
import { fmtCurrency, fmtCurrencyCompact, fmtDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

interface Asset {
  id: string;
  accountId: string;
  accountName: string;
  provider: string;
  service: string;
  resourceId: string;
  region: string;
  name: string;
  resourceType: string;
  estMonthlyCost: number;
  cost30d: number;
  cost7d: number;
  cost24h: number;
  hourlyAvg: number;
  utilization: number;
  eventCost: number;
  eventCount: number;
  metadata: Record<string, unknown>;
}

interface Data {
  summary: { total: number; cost30d: number; cost7d: number; estMonthly: number; eventCost: number; eventCount: number; avgUtilization: number };
  byService: Array<{ key: string; cost: number; count: number }>;
  byProvider: Array<{ key: string; cost: number; count: number }>;
  byRegion: Array<{ key: string; cost: number; count: number }>;
  assets: Asset[];
}

interface Detail {
  asset: Asset;
  hourly: Array<{ time: string; cost: number }>;
  events: Array<{ id: string; customer: string; type: string; region: string; startedAt: string; costImpact: number; share: number }>;
}

const PROVIDER_LABEL: Record<string, string> = { aws: "AWS", gcp: "GCP", newrelic: "New Relic" };
const PROVIDER_COLOR: Record<string, string> = { aws: "#f0a500", gcp: "#4285f4", newrelic: "#1c9f5a" };

export default function AssetsCostPage() {
  const [data, setData] = useState<Data | null>(null);
  const [accounts, setAccounts] = useState<Array<{ id: string; name: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [provider, setProvider] = useState("all");
  const [service, setService] = useState("all");
  const [region, setRegion] = useState("all");
  const [account, setAccount] = useState("all");
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState<Detail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    const params = new URLSearchParams();
    if (provider !== "all") params.set("provider", provider);
    if (service !== "all") params.set("service", service);
    if (region !== "all") params.set("region", region);
    if (account !== "all") params.set("accountId", account);
    if (q) params.set("q", q);
    fetch("/api/cost/assets?" + params.toString())
      .then((r) => r.json())
      .then(setData)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [provider, service, region, account, q]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    fetch("/api/providers")
      .then((r) => r.json())
      .then((j) => setAccounts((j.accounts || []).map((a: { id: string; name: string }) => ({ id: a.id, name: a.name }))))
      .catch(() => {});
  }, []);

  const openDetail = useCallback((asset: Asset) => {
    setDetailLoading(true);
    setSelected(null);
    fetch("/api/cost/assets?asset=" + encodeURIComponent(asset.accountId + "::" + asset.resourceId))
      .then((r) => r.json())
      .then((d) => setSelected(d))
      .catch(() => {})
      .finally(() => setDetailLoading(false));
  }, []);

  const exportCsv = () => {
    const params = new URLSearchParams({ format: "csv" });
    if (provider !== "all") params.set("provider", provider);
    if (service !== "all") params.set("service", service);
    if (region !== "all") params.set("region", region);
    if (account !== "all") params.set("accountId", account);
    if (q) params.set("q", q);
    const a = document.createElement("a");
    a.href = "/api/cost/assets?" + params.toString();
    a.download = "eventscale-assets-cost.csv";
    a.click();
  };

  const services = useMemo(() => (data ? ["all", ...data.byService.map((s) => s.key)] : ["all"]), [data]);
  const regions = useMemo(() => (data ? ["all", ...data.byRegion.map((r) => r.key)] : ["all"]), [data]);
  const s = data?.summary;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Cost by asset</h1>
          <p className="text-sm text-muted-foreground">Every infra asset, its actual spend, utilization and attributed event impact</p>
        </div>
        <Button variant="outline" size="sm" className="gap-1.5" onClick={exportCsv} disabled={!data}>
          <Download className="h-4 w-4" /> Export CSV
        </Button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard title="Assets" value={String(s?.total ?? 0)} sub="across filtered accounts" icon={Server} iconClass="bg-blue-500/10 text-blue-600" />
        <MetricCard title="Actual spend (30d)" value={fmtCurrencyCompact(s?.cost30d || 0)} sub={`vs ${fmtCurrencyCompact(s?.estMonthly || 0)} listed/mo`} icon={Cloud} iconClass="bg-amber-500/10 text-amber-600" />
        <MetricCard title="Event impact" value={fmtCurrencyCompact(s?.eventCost || 0)} sub={`${s?.eventCount || 0} correlated events`} icon={Box} iconClass="bg-violet-500/10 text-violet-600" />
        <MetricCard title="Avg utilization" value={s ? s.avgUtilization + "%" : "—"} sub="cpu util across compute" icon={Gauge} iconClass="bg-emerald-500/10 text-emerald-600" />
      </div>

      <Card>
        <CardContent className="space-y-3 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search name, id, service…"
              className="h-9 flex-1 rounded-md border border-input bg-background px-3 text-sm"
            />
            <select value={provider} onChange={(e) => setProvider(e.target.value)} className="h-9 rounded-md border border-input bg-background px-3 text-sm">
              <option value="all">All providers</option>
              <option value="aws">AWS</option>
              <option value="gcp">GCP</option>
              <option value="newrelic">New Relic</option>
            </select>
            <select value={service} onChange={(e) => setService(e.target.value)} className="h-9 max-w-[180px] rounded-md border border-input bg-background px-3 text-sm">
              {services.map((srv) => (
                <option key={srv} value={srv}>{srv === "all" ? "All services" : srv}</option>
              ))}
            </select>
            <select value={region} onChange={(e) => setRegion(e.target.value)} className="h-9 rounded-md border border-input bg-background px-3 text-sm">
              {regions.map((rg) => (
                <option key={rg} value={rg}>{rg === "all" ? "All regions" : rg}</option>
              ))}
            </select>
            <select value={account} onChange={(e) => setAccount(e.target.value)} className="h-9 max-w-[200px] rounded-md border border-input bg-background px-3 text-sm">
              <option value="all">All accounts</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </select>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="pb-2">
            <CardTitle>Spend by service</CardTitle>
            <CardDescription>Actual 30-day cost per cloud service</CardDescription>
          </CardHeader>
          <CardContent>
            {loading || !data ? <LoadingChart /> : <BarsChart data={data.byService.map((x) => ({ name: x.key, value: x.cost }))} xKey="name" yKey="value" name="Cost" height={240} format={fmtCurrencyCompact} />}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle>By provider</CardTitle>
            <CardDescription>30-day cost share</CardDescription>
          </CardHeader>
          <CardContent>
            {loading || !data ? <LoadingChart /> : <DonutChart data={data.byProvider.map((x) => ({ name: PROVIDER_LABEL[x.key] || x.key, value: x.cost }))} colors={[PROVIDER_COLOR.aws, PROVIDER_COLOR.gcp, PROVIDER_COLOR.newrelic]} />}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle>Asset inventory & cost</CardTitle>
          <CardDescription>{data?.assets.length || 0} assets — click a row for hourly cost, utilization and event attribution</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {loading ? (
            <LoadingChart height={240} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                    <th className="px-4 py-2 font-medium">Asset</th>
                    <th className="px-4 py-2 font-medium">Provider</th>
                    <th className="px-4 py-2 font-medium">Service</th>
                    <th className="px-4 py-2 font-medium">Region</th>
                    <th className="px-4 py-2 text-right font-medium">List / mo</th>
                    <th className="px-4 py-2 text-right font-medium">Cost 30d</th>
                    <th className="px-4 py-2 text-right font-medium">Hourly</th>
                    <th className="px-4 py-2 font-medium">Utilization</th>
                    <th className="px-4 py-2 text-right font-medium">Event impact</th>
                    <th className="px-4 py-2 font-medium"></th>
                  </tr>
                </thead>
                <tbody>
                  {data?.assets.map((a) => (
                    <tr key={a.id} onClick={() => openDetail(a)} className="cursor-pointer border-b transition-colors hover:bg-muted/40 last:border-0">
                      <td className="px-4 py-2">
                        <p className="max-w-[220px] truncate font-medium">{a.name}</p>
                        <p className="font-mono text-[10px] text-muted-foreground">{a.resourceId}</p>
                      </td>
                      <td className="px-4 py-2">
                        <Badge variant="secondary" className="gap-1">
                          <ProviderIcon provider={a.provider} size={13} />
                          {PROVIDER_LABEL[a.provider] || a.provider}
                        </Badge>
                      </td>
                      <td className="px-4 py-2 text-muted-foreground">
                        <AwsServiceLabel service={a.service} iconSize={16} />
                      </td>
                      <td className="px-4 py-2 text-muted-foreground">{a.region}</td>
                      <td className="px-4 py-2 text-right text-muted-foreground">{fmtCurrencyCompact(a.estMonthlyCost)}</td>
                      <td className="px-4 py-2 text-right font-semibold">{fmtCurrency(a.cost30d)}</td>
                      <td className="px-4 py-2 text-right text-muted-foreground">{fmtCurrency(a.hourlyAvg)}</td>
                      <td className="px-4 py-2">
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 w-16 overflow-hidden rounded-sm bg-muted">
                            <div className={cn("h-full", a.utilization >= 75 ? "bg-red-500" : a.utilization >= 50 ? "bg-amber-500" : "bg-emerald-500")} style={{ width: Math.min(100, a.utilization) + "%" }} />
                          </div>
                          <span className="text-xs text-muted-foreground">{a.utilization}%</span>
                        </div>
                      </td>
                      <td className="px-4 py-2 text-right">
                        {a.eventCount > 0 ? (
                          <span className="font-semibold text-violet-600">{fmtCurrency(a.eventCost)} <span className="text-[10px] text-muted-foreground">({a.eventCount})</span></span>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="px-4 py-2 text-right">
                        <Button variant="ghost" size="sm" className="h-7 px-2" onClick={(e) => { e.stopPropagation(); openDetail(a); }}>
                          <Eye className="h-3.5 w-3.5" />
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={!!selected} onOpenChange={(o) => !o && setSelected(null)}>
        <DialogContent className="max-w-2xl">
          {detailLoading ? (
            <LoadingChart height={200} label="Loading asset detail…" />
          ) : selected ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <span className="flex h-7 w-7 items-center justify-center rounded-md bg-primary/10 text-primary">
                    {resolveAwsService(selected.asset.service) ? (
                      <AwsServiceIcon service={selected.asset.service} size={20} />
                    ) : (
                      <Server className="h-4 w-4" />
                    )}
                  </span>
                  {selected.asset.name}
                </DialogTitle>
                <DialogDescription className="flex flex-wrap items-center gap-1">
                  <AwsServiceIcon service={selected.asset.service} size={14} />
                  <span>
                    {selected.asset.service} · {selected.asset.resourceType} · {selected.asset.region} · {selected.asset.accountName || selected.asset.accountId}
                  </span>
                </DialogDescription>
              </DialogHeader>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Stat label="List / mo" value={fmtCurrency(selected.asset.estMonthlyCost)} />
                <Stat label="Cost 30d" value={fmtCurrency(selected.asset.cost30d)} />
                <Stat label="Utilization" value={selected.asset.utilization + "%"} />
                <Stat label="Event impact" value={selected.asset.eventCount ? fmtCurrency(selected.asset.eventCost) + " (" + selected.asset.eventCount + ")" : "—"} />
              </div>

              <div>
                <p className="mb-2 text-sm font-medium">Hourly cost (7d)</p>
                <TrendChart data={selected.hourly} xKey="time" height={200} format={fmtCurrency} lines={[{ key: "cost", name: "Cost", color: "#2563eb" }]} />
              </div>

              <div>
                <p className="mb-2 text-sm font-medium">Attributed events</p>
                {selected.events.length === 0 ? (
                  <p className="py-4 text-center text-sm text-muted-foreground">No events correlated to this asset.</p>
                ) : (
                  <div className="max-h-48 space-y-1.5 overflow-y-auto">
                    {selected.events.map((e) => (
                      <div key={e.id} className="flex items-center justify-between rounded-lg border border-border/60 px-3 py-2 text-sm">
                        <div className="min-w-0">
                          <p className="truncate font-medium">{e.type} — {e.customer}</p>
                          <p className="text-xs text-muted-foreground">{e.region} · {fmtDateTime(e.startedAt)}</p>
                        </div>
                        <span className="shrink-0 font-semibold text-violet-600">{fmtCurrency(e.costImpact)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {Object.keys(selected.asset.metadata || {}).length ? (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {Object.entries(selected.asset.metadata).slice(0, 9).map(([k, v]) => (
                    <div key={k} className="rounded-md border px-3 py-2">
                      <p className="text-[10px] uppercase tracking-wide text-muted-foreground">{k}</p>
                      <p className="truncate text-sm font-medium">{typeof v === "object" ? JSON.stringify(v) : String(v)}</p>
                    </div>
                  ))}
                </div>
              ) : null}
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border p-3">
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="mt-0.5 truncate text-base font-bold">{value}</p>
    </div>
  );
}
