"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Download, Link2, RefreshCw, Search, Unlink, Upload, Users, Wand2, X } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { MetricCard } from "@/components/metric-card";
import { AwsServiceLabel } from "@/components/aws-service-icon";
import { LoadingChart } from "@/components/charts";
import { fmtCurrency } from "@/lib/format";
import { cn } from "@/lib/utils";

interface CustomerRow {
  id: string;
  name: string;
  aliases: string[];
  assetCount: number;
  spend: number;
}

interface AssetRow {
  id: string;
  name: string;
  resourceId: string;
  resourceType: string;
  service: string;
  region: string;
  provider: string;
  spend: number;
  customerId: string | null;
  customerName: string | null;
  source: "manual" | "auto" | null;
  matchedOn: string | null;
  ignored: boolean;
  suggestedCustomerId: string | null;
  suggestedCustomerName: string | null;
  suggestedReason: string | null;
}

interface Board {
  customers: CustomerRow[];
  assets: AssetRow[];
  totals: { assets: number; linked: number; unmapped: number; ignored: number; coveragePct: number; spend: number };
}

export default function AssetsMappingPage() {
  const [board, setBoard] = useState<Board | null>(null);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [aliases, setAliases] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "unmapped" | "mapped" | "suggested">("unmapped");
  const [regionFilter, setRegionFilter] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [targetCustomer, setTargetCustomer] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const json = await (await fetch("/api/customers/assets")).json();
      if (!json.ok) throw new Error(json.error || "Failed to load mapping");
      setBoard(json);
      setTargetCustomer((prev) => prev || json.customers?.[0]?.id || "");
    } catch (err) {
      toast.error(String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const statusFiltered = useMemo(() => {
    let list = board?.assets || [];
    if (filter === "unmapped") list = list.filter((a) => !a.customerId && !a.ignored);
    if (filter === "mapped") list = list.filter((a) => !!a.customerId);
    if (filter === "suggested") list = list.filter((a) => !a.customerId && a.suggestedCustomerId);
    return list;
  }, [board, filter]);

  const regionCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const a of statusFiltered) counts[a.region] = (counts[a.region] || 0) + 1;
    return counts;
  }, [statusFiltered]);

  const regions = useMemo(() => Object.keys(regionCounts).sort(), [regionCounts]);

  const rows = useMemo(() => {
    let list = statusFiltered;
    if (regionFilter) list = list.filter((a) => a.region === regionFilter);
    const q = query.trim().toLowerCase();
    if (q) {
      list = list.filter((a) =>
        [a.name, a.resourceId, a.resourceType, a.service, a.region, a.customerName, a.suggestedCustomerName].some((v) =>
          String(v || "").toLowerCase().includes(q)
        )
      );
    }
    return list;
  }, [statusFiltered, regionFilter, query]);

  async function saveCustomer() {
    setBusy(true);
    try {
      const res = await fetch("/api/customers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, aliases }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error);
      toast.success("Customer saved", { description: "Aliases like netflix match ASGs such as prod-web-netflix." });
      setName("");
      setAliases("");
      await load();
      if (json.customer?.id) setTargetCustomer(json.customer.id);
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function mutate(body: Record<string, unknown>) {
    setBusy(true);
    try {
      const res = await fetch("/api/customers/assets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error);
      setBoard(json);
      setSelected(new Set());
      if (body.op === "auto") toast.success(`Auto-linked ${json.linked || 0} assets`);
      else if (body.op === "import") toast.success(`Imported ${json.linked || 0} links` + (json.unmatched ? `, ${json.unmatched} unmatched` : ""));
      else toast.success(body.op === "unlink" ? "Unlinked selected assets" : "Linked selected assets");
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function exportCsv() {
    const res = await fetch("/api/customers/assets?format=csv");
    if (!res.ok) {
      toast.error("Export failed");
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "assets-mapping.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  async function importCsv(file: File) {
    const csv = await file.text();
    await mutate({ op: "import", csv });
  }

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const totals = board?.totals;
  const targetCustomerObj = board?.customers.find((c) => c.id === targetCustomer);
  const assetNameMap = useMemo(
    () => new Map((board?.assets || []).map((a) => [a.id, a.name || a.resourceId])),
    [board?.assets]
  );
  const selectedTrayItems = useMemo(() => {
    if (!selected.size) return [];
    const counts = new Map<string, number>();
    for (const id of selected) {
      const name = assetNameMap.get(id) || id;
      counts.set(name, (counts.get(name) || 0) + 1);
    }
    return Array.from(counts.entries()).map(([name, n]) => (n > 1 ? `${name} (${n})` : name));
  }, [assetNameMap, selected]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Assets mapping</h1>
          <p className="text-sm text-muted-foreground">
            Map infrastructure to customers. Auto-match uses name tokens — <code className="text-xs">prod-web-netflix</code> → Netflix,{" "}
            <code className="text-xs">Prod-ums-hotstar</code> → Hotstar. Cost Explorer uses this mapping to split spend by customer.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={exportCsv} disabled={busy || !board}>
            <Download className="h-3.5 w-3.5" /> Export CSV
          </Button>
          <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()} disabled={busy}>
            <Upload className="h-3.5 w-3.5" /> Import CSV
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) importCsv(file);
              e.target.value = "";
            }}
          />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard title="Coverage" value={`${totals?.coveragePct ?? 0}%`} sub="discovered assets linked" icon={Users} iconClass="bg-primary/10 text-primary" />
        <MetricCard title="Linked" value={String(totals?.linked ?? 0)} sub={`${totals?.unmapped ?? 0} still unmapped`} icon={Link2} iconClass="bg-emerald-500/10 text-emerald-600" />
        <MetricCard title="Customers" value={String(board?.customers.length ?? 0)} sub="with aliases" icon={Users} iconClass="bg-violet-500/10 text-violet-600" />
        <MetricCard title="Mapped spend" value={fmtCurrency(totals?.spend || 0)} sub="est. monthly from linked assets" icon={Link2} iconClass="bg-amber-500/10 text-amber-600" />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>Customers & aliases</CardTitle>
            <CardDescription>CSV columns: asset_id, resource_id, asset_name, customer, aliases. Empty customer unlinks the asset.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Input placeholder="Netflix" value={name} onChange={(e) => setName(e.target.value)} />
            <Input placeholder="Aliases: netflix, nflx" value={aliases} onChange={(e) => setAliases(e.target.value)} />
            <Button onClick={saveCustomer} disabled={busy || !name.trim()} className="w-full">
              Save customer
            </Button>
            <div className="max-h-72 space-y-2 overflow-y-auto">
              {(board?.customers || []).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setTargetCustomer(c.id)}
                  className={cn(
                    "w-full rounded-lg border p-2 text-left text-sm",
                    targetCustomer === c.id ? "border-primary bg-primary/5" : "hover:bg-muted/50"
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{c.name}</span>
                    <span className="text-xs text-muted-foreground">{c.assetCount} assets</span>
                  </div>
                  <p className="mt-1 text-[11px] text-muted-foreground">{c.aliases.join(", ") || "no aliases"}</p>
                </button>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader className="space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <CardTitle>Infrastructure</CardTitle>
                <CardDescription>Select many assets, then link to the highlighted customer — or run automatic matching.</CardDescription>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => mutate({ op: "auto" })} disabled={busy}>
                  <Wand2 className="h-3.5 w-3.5" /> Auto-map
                </Button>
                <Button size="sm" onClick={() => mutate({ op: "link", assetIds: [...selected], customerId: targetCustomer })} disabled={busy || !selected.size || !targetCustomer}>
                  <Link2 className="h-3.5 w-3.5" /> Link selected
                </Button>
                <Button size="sm" variant="ghost" onClick={() => mutate({ op: "unlink", assetIds: [...selected] })} disabled={busy || !selected.size}>
                  <Unlink className="h-3.5 w-3.5" /> Unlink
                </Button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[180px] flex-1">
                <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input className="pl-8" placeholder="Search name, ASG, service, region…" value={query} onChange={(e) => setQuery(e.target.value)} />
              </div>
              {(["unmapped", "suggested", "mapped", "all"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFilter(f)}
                  className={cn(
                    "rounded-md px-2.5 py-1 text-xs font-medium capitalize",
                    filter === f ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
                  )}
                >
                  {f}
                </button>
              ))}
              <Button size="sm" variant="outline" onClick={load} disabled={loading}>
                <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
              </Button>
            </div>
            {regions.length > 1 && (
              <div className="flex flex-wrap gap-1.5">
                {regions.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setRegionFilter(regionFilter === r ? null : r)}
                    className={cn(
                      "rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors",
                      regionFilter === r
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-muted/50 text-muted-foreground hover:border-primary/50 hover:text-foreground"
                    )}
                  >
                    {r} <span className="opacity-70">{regionCounts[r]}</span>
                  </button>
                ))}
                {regionFilter && (
                  <button
                    type="button"
                    onClick={() => setRegionFilter(null)}
                    className="rounded-full border border-dashed border-border px-2.5 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
                  >
                    clear
                  </button>
                )}
              </div>
            )}
          </CardHeader>
          <CardContent>
            {loading && !board ? (
              <LoadingChart height={220} label="Loading assets…" />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                      <th className="py-2 pr-2">
                        <input
                          type="checkbox"
                          checked={rows.length > 0 && rows.every((r) => selected.has(r.id))}
                          onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())}
                        />
                      </th>
                      <th className="py-2">Asset</th>
                      <th>Type</th>
                      <th>Customer</th>
                      <th className="text-right">Spend</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.slice(0, 200).map((a) => (
                      <tr key={a.id} className="border-b align-top">
                        <td className="py-2 pr-2">
                          <input type="checkbox" checked={selected.has(a.id)} onChange={() => toggle(a.id)} />
                        </td>
                        <td className="py-2">
                          <p className="font-medium">{a.name || a.resourceId}</p>
                          <p className="text-[11px] text-muted-foreground">
                            {a.resourceId} · {a.region} · {a.provider}
                          </p>
                        </td>
                        <td className="py-2 text-muted-foreground">
                          {a.resourceType}
                          <span className="block text-[11px]">
                            <AwsServiceLabel service={a.service} iconSize={13} />
                          </span>
                        </td>
                        <td className="py-2">
                          {a.customerName ? (
                            <div className="flex flex-wrap items-center gap-1">
                              <Badge variant="secondary">{a.customerName}</Badge>
                              <Badge variant="outline">{a.source}</Badge>
                              {a.matchedOn && a.source === "auto" ? <span className="text-[11px] text-muted-foreground">via {a.matchedOn}</span> : null}
                            </div>
                          ) : a.suggestedCustomerName ? (
                            <button
                              type="button"
                              className="text-left text-xs text-primary underline"
                              onClick={() => mutate({ op: "link", assetIds: [a.id], customerId: a.suggestedCustomerId })}
                            >
                              Suggested: {a.suggestedCustomerName}
                              <span className="block text-[11px] font-normal text-muted-foreground no-underline">{a.suggestedReason}</span>
                            </button>
                          ) : a.ignored ? (
                            <span className="text-xs text-muted-foreground">Unlinked (auto skipped)</span>
                          ) : (
                            <span className="text-xs text-muted-foreground">Unmapped</span>
                          )}
                        </td>
                        <td className="py-2 text-right">{fmtCurrency(a.spend)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {rows.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">No assets in this view. Scan infrastructure first, then add customers or import a CSV.</p> : null}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Floating selection tray — portaled to body so ancestor transforms can't
          break fixed positioning; stays visible while scrolling through assets */}
      {selected.size > 0 && typeof document !== "undefined"
        ? createPortal(
            <div className="fixed bottom-5 left-1/2 z-50 w-full max-w-3xl -translate-x-1/2 px-4">
              <div className="flex items-center gap-3 rounded-xl border bg-card px-4 py-3 shadow-2xl">
                <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-0.5">
                  {selectedTrayItems.slice(0, 8).map((item) => (
                    <span key={item} className="shrink-0 whitespace-nowrap rounded-md bg-muted px-2 py-1 font-mono text-[11px]">
                      {item}
                    </span>
                  ))}
                  {selectedTrayItems.length > 8 ? (
                    <span className="shrink-0 text-xs text-muted-foreground">+{selectedTrayItems.length - 8} more</span>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-2 border-l pl-3">
                  <span className="whitespace-nowrap text-sm font-semibold text-foreground">{selected.size} selected</span>
                  <Button
                    size="sm"
                    onClick={() => mutate({ op: "link", assetIds: [...selected], customerId: targetCustomer })}
                    disabled={busy || !targetCustomer}
                    className="bg-primary font-semibold text-primary-foreground"
                  >
                    <Link2 className="h-3.5 w-3.5" />
                    {targetCustomerObj ? `Link → ${targetCustomerObj.name}` : "Set target first"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setSelected(new Set())}
                    className="text-muted-foreground hover:text-foreground"
                    title="Clear selection"
                  >
                    <X className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            </div>,
            document.body
          )
        : null}
    </div>
  );
}
