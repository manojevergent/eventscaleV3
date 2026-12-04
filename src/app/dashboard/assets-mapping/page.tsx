"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Download,
  Filter,
  Globe,
  Layers,
  Link2,
  ListFilter,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Server,
  Trash2,
  Unlink,
  Upload,
  Users,
  Wand2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { MetricCard } from "@/components/metric-card";
import { LoadingChart } from "@/components/charts";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { fmtCurrency, fmtCompact } from "@/lib/format";
import { REGION_NAMES } from "@/lib/region-constants";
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
  source: "manual" | "auto" | "asg-inherit" | null;
  matchedOn: string | null;
  ignored: boolean;
  suggestedCustomerId: string | null;
  suggestedCustomerName: string | null;
  suggestedReason: string | null;
}

interface AsgGroup {
  key: string;
  asgName: string;
  service: string;
  region: string;
  provider: string;
  instanceCount: number;
  instanceTypes: string[];
  totalSpend: number;
  assetIds: string[];
  resourceIds: string[];
  customerId: string | null;
  customerName: string | null;
  source: "manual" | "auto" | "asg-inherit" | null;
  matchedOn: string | null;
  ignored: boolean;
  suggestedCustomerId: string | null;
  suggestedCustomerName: string | null;
  suggestedReason: string | null;
  assets: AssetRow[];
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
  const [debouncedQuery, setDebouncedQuery] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(query), 150);
    return () => clearTimeout(t);
  }, [query]);

  const [customerQuery, setCustomerQuery] = useState("");
  const [debouncedCustomerQuery, setDebouncedCustomerQuery] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebouncedCustomerQuery(customerQuery), 150);
    return () => clearTimeout(t);
  }, [customerQuery]);

  const [filter, setFilter] = useState<"all" | "unmapped" | "mapped" | "suggested">("unmapped");
  const [viewMode, setViewMode] = useState<"asg" | "individual">("asg");
  const [regionFilter, setRegionFilter] = useState<string>("all");
  const [customerFilter, setCustomerFilter] = useState<string>("all");
  const [groupByRegion, setGroupByRegion] = useState(false);
  const [expandedAsgs, setExpandedAsgs] = useState<Set<string>>(new Set());
  const [expandedRegions, setExpandedRegions] = useState<Set<string>>(new Set(["all"]));
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [targetCustomer, setTargetCustomer] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  // Edit Customer Dialog State
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [editingCustomer, setEditingCustomer] = useState<CustomerRow | null>(null);
  const [editName, setEditName] = useState("");
  const [editAliases, setEditAliases] = useState("");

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

  // Distinct regions from discovered assets
  const availableRegions = useMemo(() => {
    const map = new Map<string, { total: number; unmapped: number }>();
    for (const a of board?.assets || []) {
      const reg = a.region || "global";
      let cur = map.get(reg);
      if (!cur) {
        cur = { total: 0, unmapped: 0 };
        map.set(reg, cur);
      }
      cur.total += 1;
      if (!a.customerId && !a.ignored) cur.unmapped += 1;
    }
    return Array.from(map.entries())
      .sort((a, b) => b[1].total - a[1].total)
      .map(([region, counts]) => ({
        region,
        label: REGION_NAMES[region] || region,
        ...counts,
      }));
  }, [board?.assets]);

  // Filtered list of individual assets
  const filteredAssets = useMemo(() => {
    let list = board?.assets || [];
    if (regionFilter !== "all") {
      list = list.filter((a) => a.region === regionFilter);
    }
    if (customerFilter !== "all") {
      list = list.filter((a) => a.customerId === customerFilter);
    }
    if (filter === "unmapped") list = list.filter((a) => !a.customerId && !a.ignored);
    if (filter === "mapped") list = list.filter((a) => Boolean(a.customerId));
    if (filter === "suggested") list = list.filter((a) => !a.customerId && a.suggestedCustomerId);
    const q = debouncedQuery.trim().toLowerCase();
    if (q) {
      list = list.filter((a) =>
        [a.name, a.resourceId, a.resourceType, a.service, a.region, a.customerName, a.suggestedCustomerName].some((v) =>
          String(v || "").toLowerCase().includes(q)
        )
      );
    }
    return list;
  }, [board?.assets, filter, regionFilter, customerFilter, debouncedQuery]);

  // IDs of all currently-visible unmapped assets — used by "Link All" one-click action.
  const linkAllUnmappedIds = useMemo(
    () => filteredAssets.filter((a) => !a.customerId && !a.ignored).map((a) => a.id),
    [filteredAssets]
  );

  // Grouped by ASG / Asset Fleet Name
  const asgGroups = useMemo(() => {
    const map = new Map<string, AsgGroup>();
    for (const a of filteredAssets) {
      const asgName = a.name || a.resourceId;
      const groupKey = `${a.region}::${a.service}::${asgName}`;
      let group = map.get(groupKey);
      if (!group) {
        group = {
          key: groupKey,
          asgName,
          service: a.service,
          region: a.region,
          provider: a.provider,
          instanceCount: 0,
          instanceTypes: [],
          totalSpend: 0,
          assetIds: [],
          resourceIds: [],
          customerId: a.customerId,
          customerName: a.customerName,
          source: a.source,
          matchedOn: a.matchedOn,
          ignored: a.ignored,
          suggestedCustomerId: a.suggestedCustomerId,
          suggestedCustomerName: a.suggestedCustomerName,
          suggestedReason: a.suggestedReason,
          assets: [],
        };
        map.set(groupKey, group);
      }
      group.instanceCount += 1;
      group.totalSpend += a.spend || 0;
      group.assetIds.push(a.id);
      group.resourceIds.push(a.resourceId);
      if (a.resourceType && !group.instanceTypes.includes(a.resourceType)) {
        group.instanceTypes.push(a.resourceType);
      }
      group.assets.push(a);

      // If instances in this group have mixed customers, mark partial
      if (group.customerId !== a.customerId) {
        group.customerId = null;
        group.customerName = "Mixed / Partial";
      }
    }
    return Array.from(map.values()).sort((a, b) => b.totalSpend - a.totalSpend);
  }, [filteredAssets]);

  // Grouped by Region
  const regionGroupedData = useMemo(() => {
    const map = new Map<string, { region: string; regionName: string; totalSpend: number; asgs: AsgGroup[]; assets: AssetRow[] }>();
    if (viewMode === "asg") {
      for (const asg of asgGroups) {
        let r = map.get(asg.region);
        if (!r) {
          r = {
            region: asg.region,
            regionName: REGION_NAMES[asg.region] || asg.region,
            totalSpend: 0,
            asgs: [],
            assets: [],
          };
          map.set(asg.region, r);
        }
        r.totalSpend += asg.totalSpend;
        r.asgs.push(asg);
      }
    } else {
      for (const a of filteredAssets) {
        let r = map.get(a.region);
        if (!r) {
          r = {
            region: a.region,
            regionName: REGION_NAMES[a.region] || a.region,
            totalSpend: 0,
            asgs: [],
            assets: [],
          };
          map.set(a.region, r);
        }
        r.totalSpend += a.spend || 0;
        r.assets.push(a);
      }
    }
    return Array.from(map.values()).sort((a, b) => b.totalSpend - a.totalSpend);
  }, [asgGroups, filteredAssets, viewMode]);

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
      toast.success("Customer saved", { description: "Aliases match ASGs and instance names." });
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

  // Edit / Update Existing Customer
  function openEditCustomer(c: CustomerRow) {
    setEditingCustomer(c);
    setEditName(c.name);
    setEditAliases(c.aliases.join(", "));
    setEditDialogOpen(true);
  }

  async function saveEditCustomer() {
    if (!editingCustomer || !editName.trim()) return;
    setBusy(true);
    try {
      const res = await fetch("/api/customers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editingCustomer.id,
          name: editName.trim(),
          aliases: editAliases,
        }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error);
      toast.success(`Updated customer ${editName}`);
      setEditDialogOpen(false);
      await load();
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteCustomer(id: string, customerName: string) {
    if (!confirm(`Are you sure you want to delete customer "${customerName}" and unlink all its assets?`)) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/customers?id=${id}`, { method: "DELETE" });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error);
      toast.success(`Deleted customer "${customerName}" and unlinked its assets.`);
      setEditDialogOpen(false);
      if (targetCustomer === id) setTargetCustomer("");
      if (customerFilter === id) setCustomerFilter("all");
      await load();
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleUnlinkCustomer(id: string, customerName: string) {
    if (!confirm(`Unlink all assets mapped to "${customerName}"?`)) return;
    setBusy(true);
    try {
      const res = await fetch("/api/customers/assets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op: "unlinkCustomer", customerId: id }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error);
      toast.success(`Unlinked all assets from "${customerName}".`);
      setEditDialogOpen(false);
      await load();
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

  // Selection handlers
  function toggleAsset(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAsg(asg: AsgGroup) {
    setSelected((prev) => {
      const next = new Set(prev);
      const allSelected = asg.assetIds.every((id) => next.has(id));
      if (allSelected) {
        asg.assetIds.forEach((id) => next.delete(id));
      } else {
        asg.assetIds.forEach((id) => next.add(id));
      }
      return next;
    });
  }

  function selectAllInRegion(assetIds: string[]) {
    setSelected((prev) => {
      const next = new Set(prev);
      const allSelected = assetIds.every((id) => next.has(id));
      if (allSelected) {
        assetIds.forEach((id) => next.delete(id));
      } else {
        assetIds.forEach((id) => next.add(id));
      }
      return next;
    });
  }

  function toggleExpandAsg(key: string) {
    setExpandedAsgs((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleExpandRegion(region: string) {
    setExpandedRegions((prev) => {
      const next = new Set(prev);
      if (next.has(region)) next.delete(region);
      else next.add(region);
      return next;
    });
  }

  const totals = board?.totals;
  const targetCustomerObj = board?.customers.find((c) => c.id === targetCustomer);

  // Stable name lookup — only rebuilds when board data changes, not on every selection toggle.
  const assetNameMap = useMemo(
    () => new Map((board?.assets || []).map((a) => [a.id, a.name || a.resourceId])),
    [board?.assets]
  );

  // Floating tray items — rebuilds only when selection or viewMode changes (not board reload).
  const selectedTrayItems = useMemo(() => {
    if (!selected.size) return [];
    if (viewMode === "asg") {
      const counts = new Map<string, number>();
      for (const id of selected) {
        const name = assetNameMap.get(id) || id;
        counts.set(name, (counts.get(name) || 0) + 1);
      }
      return Array.from(counts.entries()).map(([name, n]) => (n > 1 ? `${name} (${n})` : name));
    }
    return Array.from(selected).map((id) => assetNameMap.get(id) || id);
  }, [assetNameMap, selected, viewMode]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Assets mapping</h1>
          <p className="text-sm text-muted-foreground">
            Map infrastructure & Auto Scaling Groups (ASGs) to customers. Group by ASG to link entire fleets in 1 click.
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
        <MetricCard title="Customers" value={String(board?.customers.length ?? 0)} sub="with active mappings" icon={Users} iconClass="bg-violet-500/10 text-violet-600" />
        <MetricCard title="Mapped spend" value={fmtCurrency(totals?.spend || 0)} sub="est. monthly from linked assets" icon={Link2} iconClass="bg-amber-500/10 text-amber-600" />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Left Column: Customers & Aliases */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle>Customers & Aliases</CardTitle>
            <CardDescription>Click a customer to set as link target, or edit/delete via action buttons.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
              <p className="text-xs font-semibold text-foreground">Add New Customer</p>
              <Input placeholder="Customer name (e.g. Dazn, Netflix)" value={name} onChange={(e) => setName(e.target.value)} />
              <Input placeholder="Aliases: dazn, netflix, nflx" value={aliases} onChange={(e) => setAliases(e.target.value)} />
              <Button size="sm" onClick={saveCustomer} disabled={busy || !name.trim()} className="w-full">
                <Plus className="h-3.5 w-3.5" /> Save Customer
              </Button>
            </div>

            <div className="max-h-[420px] space-y-1.5 overflow-y-auto pt-2 border-t">
              <div className="mb-2 pb-2 border-b border-border/40">
                <Input
                  placeholder="Search customers…"
                  value={customerQuery}
                  onChange={(e) => setCustomerQuery(e.target.value)}
                  className="h-7 text-xs"
                />
              </div>

              <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-1">
                <span>
                  Customers (
                  {(board?.customers || []).filter((c) =>
                    debouncedCustomerQuery === ""
                      ? true
                      : c.name.toLowerCase().includes(debouncedCustomerQuery.toLowerCase()) ||
                        c.aliases.some((a) => a.toLowerCase().includes(debouncedCustomerQuery.toLowerCase()))
                  ).length}
                  )
                </span>
                {customerFilter !== "all" || debouncedCustomerQuery !== "" ? (
                  <button
                    type="button"
                    onClick={() => {
                      setCustomerFilter("all");
                      setCustomerQuery("");
                    }}
                    className="text-primary hover:underline font-normal text-[10px]"
                  >
                    Clear
                  </button>
                ) : null}
              </div>

              {(board?.customers || [])
                .filter((c) =>
                  debouncedCustomerQuery === ""
                    ? true
                    : c.name.toLowerCase().includes(debouncedCustomerQuery.toLowerCase()) ||
                      c.aliases.some((a) => a.toLowerCase().includes(debouncedCustomerQuery.toLowerCase()))
                )
                .map((c) => {
                const isTarget = targetCustomer === c.id;
                const isFiltered = customerFilter === c.id;

                return (
                  <div
                    key={c.id}
                    className={cn(
                      "group rounded-lg border p-2.5 transition-all text-xs",
                      isTarget
                        ? "border-primary bg-primary/10 shadow-sm"
                        : isFiltered
                        ? "border-violet-500 bg-violet-500/10 shadow-sm"
                        : "hover:bg-muted/40 border-border bg-card"
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setTargetCustomer(c.id);
                          setCustomerFilter("all");
                          setFilter("unmapped");
                        }}
                        className="cursor-pointer font-semibold text-foreground hover:text-primary text-sm text-left truncate flex-1"
                        title={`Select ${c.name} as link target — shows unmapped assets`}
                      >
                        {c.name}
                      </button>

                      <Badge
                        variant={isTarget ? "default" : "secondary"}
                        className="text-[10px] font-mono shrink-0 cursor-pointer"
                        onClick={() => setCustomerFilter(customerFilter === c.id ? "all" : c.id)}
                        title="Filter table by this customer"
                      >
                        {c.assetCount} assets
                      </Badge>
                    </div>

                    <p className="mt-0.5 text-[11px] text-muted-foreground truncate font-mono">
                      {c.aliases.join(", ") || "no aliases"}
                    </p>

                    {/* Customer Action Strip */}
                    <div className="mt-2 flex items-center justify-between pt-1.5 border-t border-border/40 text-[11px]">
                      <span className="text-[10px] text-muted-foreground font-mono">
                        {fmtCurrency(c.spend)}/mo
                      </span>

                      <div className="flex items-center gap-1">
                        {/* Filter table to this customer */}
                        <button
                          type="button"
                          onClick={() => setCustomerFilter(customerFilter === c.id ? "all" : c.id)}
                          className={cn(
                            "cursor-pointer rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground",
                            isFiltered && "bg-violet-500 text-white hover:bg-violet-600 hover:text-white"
                          )}
                          title={isFiltered ? "Clear filter" : `Filter table to ${c.name} assets`}
                        >
                          <Filter className="h-3.5 w-3.5" />
                        </button>

                        {/* Edit Customer */}
                        <button
                          type="button"
                          onClick={() => openEditCustomer(c)}
                          className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                          title="Edit name & aliases"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>

                        {/* Unlink All */}
                        {c.assetCount > 0 ? (
                          <button
                            type="button"
                            onClick={() => handleUnlinkCustomer(c.id, c.name)}
                            className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-muted hover:text-amber-600"
                            title={`Unlink all ${c.assetCount} assets from ${c.name}`}
                          >
                            <Unlink className="h-3.5 w-3.5" />
                          </button>
                        ) : null}

                        {/* Delete Customer */}
                        <button
                          type="button"
                          onClick={() => handleDeleteCustomer(c.id, c.name)}
                          className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                          title="Delete customer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>

        {/* Right Column: Infrastructure ASG / Asset Mapping Board */}
        <Card className="lg:col-span-2 flex flex-col overflow-hidden">
          <CardHeader className="sticky top-0 z-10 bg-card border-b space-y-3 pb-3 shrink-0">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Server className="h-4 w-4 text-primary" />
                  <span>Infrastructure & ASG Mapping</span>
                </CardTitle>
                <CardDescription className="text-xs">
                  {viewMode === "asg"
                    ? `Showing ${asgGroups.length} Auto Scaling Groups (${filteredAssets.length} total instances)`
                    : `Showing ${filteredAssets.length} individual cloud assets`}
                  {customerFilter !== "all"
                    ? ` · Filtered to: ${board?.customers.find((c) => c.id === customerFilter)?.name}`
                    : targetCustomerObj
                    ? ` · Target: ${targetCustomerObj.name}`
                    : ""}
                </CardDescription>
              </div>

              {/* Action Buttons */}
              <div className="flex flex-wrap gap-1.5">
                <Button size="sm" variant="outline" onClick={() => mutate({ op: "auto" })} disabled={busy}>
                  <Wand2 className="h-3.5 w-3.5" /> Auto-map
                </Button>
                {targetCustomer && linkAllUnmappedIds.length > 0 ? (
                  <Button
                    size="sm"
                    onClick={() => mutate({ op: "link", assetIds: linkAllUnmappedIds, customerId: targetCustomer })}
                    disabled={busy}
                    className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold shadow-sm"
                    title={`Link all ${linkAllUnmappedIds.length} visible unmapped assets to ${targetCustomerObj?.name}`}
                  >
                    <Link2 className="h-3.5 w-3.5" /> Link All {linkAllUnmappedIds.length} → {targetCustomerObj?.name}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  onClick={() => mutate({ op: "link", assetIds: [...selected], customerId: targetCustomer })}
                  disabled={busy || !selected.size || !targetCustomer}
                  className="bg-primary text-primary-foreground font-semibold shadow-sm"
                >
                  <Link2 className="h-3.5 w-3.5" /> Link Selected ({selected.size})
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => mutate({ op: "unlink", assetIds: [...selected] })}
                  disabled={busy || !selected.size}
                  className="text-destructive hover:bg-destructive/10"
                >
                  <Unlink className="h-3.5 w-3.5" /> Unlink
                </Button>
              </div>
            </div>

            {/* Filter Controls Toolbar */}
            <div className="flex flex-wrap items-center gap-2 pt-1 border-t">
              {/* Search */}
              <div className="relative min-w-[160px] flex-1">
                <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                <Input
                  className="h-8 pl-8 text-xs font-mono"
                  placeholder="Search ASG, name, id, service…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>

              {/* View Mode Switcher: Group by ASG vs Individual */}
              <div className="flex items-center rounded-lg border bg-muted/40 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setViewMode("asg")}
                  className={cn(
                    "cursor-pointer rounded px-2.5 py-1 font-medium transition-all",
                    viewMode === "asg"
                      ? "bg-background text-foreground shadow-sm font-semibold"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                  title="Group EC2 instances by Auto Scaling Group name"
                >
                  <span className="flex items-center gap-1">
                    <Layers className="h-3 w-3" />
                    <span>Link by ASG</span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("individual")}
                  className={cn(
                    "cursor-pointer rounded px-2.5 py-1 font-medium transition-all",
                    viewMode === "individual"
                      ? "bg-background text-foreground shadow-sm font-semibold"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  Individual Assets
                </button>
              </div>

              {/* Region Filter Dropdown */}
              <select
                value={regionFilter}
                onChange={(e) => setRegionFilter(e.target.value)}
                className="h-8 rounded-md border border-input bg-background px-2.5 text-xs font-medium text-foreground outline-none cursor-pointer"
              >
                <option value="all">All Regions ({board?.assets.length || 0})</option>
                {availableRegions.map((r) => (
                  <option key={r.region} value={r.region}>
                    {r.region} ({r.total} assets{r.unmapped ? ` · ${r.unmapped} unmapped` : ""})
                  </option>
                ))}
              </select>

              {/* Group by Region Toggle Button */}
              <button
                type="button"
                onClick={() => setGroupByRegion((prev) => !prev)}
                className={cn(
                  "cursor-pointer inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
                  groupByRegion
                    ? "border-primary/50 bg-primary/10 text-primary font-semibold"
                    : "bg-background text-muted-foreground hover:bg-muted"
                )}
                title="Group table into regional sections"
              >
                <Globe className="h-3 w-3" />
                <span>Group by Region</span>
              </button>

              {/* Status Filter */}
              <div className="flex items-center rounded-lg border bg-background p-0.5 text-xs">
                {(["unmapped", "suggested", "mapped", "all"] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setFilter(f)}
                    className={cn(
                      "cursor-pointer rounded px-2 py-1 font-medium capitalize transition-colors text-[11px]",
                      filter === f ? "bg-primary text-primary-foreground font-semibold" : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {f}
                  </button>
                ))}
              </div>

              <Button size="sm" variant="outline" onClick={load} disabled={loading} className="h-8 px-2">
                <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
              </Button>
            </div>
          </CardHeader>

          <CardContent className="p-0 overflow-y-auto flex-1" style={{ maxHeight: "calc(100vh - 280px)" }}>
            {loading && !board ? (
              <LoadingChart height={220} label="Loading assets…" />
            ) : (
              <div className="overflow-x-auto">
                {/* 1. Grouped by Region Sections */}
                {groupByRegion ? (
                  <div className="divide-y">
                    {regionGroupedData.map((regGroup) => {
                      const isExpanded = expandedRegions.has(regGroup.region) || expandedRegions.has("all");
                      const allAssetIds = viewMode === "asg"
                        ? regGroup.asgs.flatMap((g) => g.assetIds)
                        : regGroup.assets.map((a) => a.id);
                      const allSelected = allAssetIds.length > 0 && allAssetIds.every((id) => selected.has(id));

                      return (
                        <div key={regGroup.region} className="border-b last:border-0">
                          {/* Region Header Strip */}
                          <div className="flex items-center justify-between bg-muted/40 px-4 py-2.5 text-xs font-medium">
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => toggleExpandRegion(regGroup.region)}
                                className="cursor-pointer text-muted-foreground hover:text-foreground"
                              >
                                {isExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                              </button>
                              <input
                                type="checkbox"
                                checked={allSelected}
                                onChange={() => selectAllInRegion(allAssetIds)}
                                className="cursor-pointer rounded border"
                                title="Select all assets in this region"
                              />
                              <Globe className="h-3.5 w-3.5 text-primary shrink-0" />
                              <span className="font-semibold text-foreground font-mono">{regGroup.region}</span>
                              <span className="text-muted-foreground">({regGroup.regionName})</span>
                              <Badge variant="outline" className="text-[10px] font-mono">
                                {viewMode === "asg" ? `${regGroup.asgs.length} ASGs` : `${regGroup.assets.length} assets`}
                              </Badge>
                            </div>

                            <div className="flex items-center gap-3">
                              <span className="font-mono text-muted-foreground">
                                Spend: <strong className="text-foreground">{fmtCurrency(regGroup.totalSpend)}/mo</strong>
                              </span>
                              <button
                                type="button"
                                onClick={() => selectAllInRegion(allAssetIds)}
                                className="cursor-pointer text-[11px] text-primary hover:underline font-medium"
                              >
                                {allSelected ? "Deselect Region" : "Select Region"}
                              </button>
                            </div>
                          </div>

                          {/* Region Body */}
                          {isExpanded ? (
                            viewMode === "asg" ? (
                              <AsgTable
                                asgs={regGroup.asgs}
                                selected={selected}
                                targetCustomer={targetCustomer}
                                expandedAsgs={expandedAsgs}
                                onToggleAsg={toggleAsg}
                                onToggleExpandAsg={toggleExpandAsg}
                                onToggleAsset={toggleAsset}
                                onLinkAsg={(asg, custId) => mutate({ op: "link", assetIds: asg.assetIds, customerId: custId || targetCustomer })}
                                onUnlinkAsg={(asg) => mutate({ op: "unlink", assetIds: asg.assetIds })}
                              />
                            ) : (
                              <IndividualTable
                                assets={regGroup.assets}
                                selected={selected}
                                onToggleAsset={toggleAsset}
                                onLinkAsset={(id, custId) => mutate({ op: "link", assetIds: [id], customerId: custId })}
                                onUnlinkAsset={(id) => mutate({ op: "unlink", assetIds: [id] })}
                              />
                            )
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  /* 2. Flat List / ASG Table */
                  viewMode === "asg" ? (
                    <AsgTable
                      asgs={asgGroups}
                      selected={selected}
                      targetCustomer={targetCustomer}
                      expandedAsgs={expandedAsgs}
                      onToggleAsg={toggleAsg}
                      onToggleExpandAsg={toggleExpandAsg}
                      onToggleAsset={toggleAsset}
                      onLinkAsg={(asg, custId) => mutate({ op: "link", assetIds: asg.assetIds, customerId: custId || targetCustomer })}
                      onUnlinkAsg={(asg) => mutate({ op: "unlink", assetIds: asg.assetIds })}
                    />
                  ) : (
                    <IndividualTable
                      assets={filteredAssets}
                      selected={selected}
                      onToggleAsset={toggleAsset}
                      onLinkAsset={(id, custId) => mutate({ op: "link", assetIds: [id], customerId: custId })}
                      onUnlinkAsset={(id) => mutate({ op: "unlink", assetIds: [id] })}
                    />
                  )
                )}

                {filteredAssets.length === 0 ? (
                  <p className="py-12 text-center text-sm text-muted-foreground">
                    No matching assets in this view. Try adjusting your search query, region, or filter.
                  </p>
                ) : null}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Edit Customer Dialog */}
      <Dialog open={editDialogOpen} onOpenChange={setEditDialogOpen}>
        <DialogContent className="max-w-md">
          {editingCustomer ? (
            <div className="space-y-4">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2 text-base">
                  <Pencil className="h-4 w-4 text-primary" />
                  <span>Edit Customer: {editingCustomer.name}</span>
                </DialogTitle>
                <DialogDescription className="text-xs">
                  Update customer name and matching aliases. Linked assets will automatically reflect changes.
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="edit-cust-name" className="text-xs font-semibold">Customer Name</Label>
                  <Input
                    id="edit-cust-name"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    placeholder="e.g. MotoGP"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="edit-cust-aliases" className="text-xs font-semibold">Aliases (comma-separated)</Label>
                  <Input
                    id="edit-cust-aliases"
                    value={editAliases}
                    onChange={(e) => setEditAliases(e.target.value)}
                    placeholder="e.g. moto, motogp, morogp"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Matching tokens used to automatically link ASGs and instance names.
                  </p>
                </div>

                {/* Footprint Summary */}
                <div className="rounded-lg border bg-muted/20 p-3 space-y-1 text-xs font-mono">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground font-sans">Currently Linked:</span>
                    <span className="font-bold text-foreground">{editingCustomer.assetCount} assets</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground font-sans">Monthly Spend:</span>
                    <span className="font-bold text-emerald-600">{fmtCurrency(editingCustomer.spend)}/mo</span>
                  </div>
                </div>
              </div>

              <DialogFooter className="flex-col sm:flex-row gap-2 pt-2 border-t">
                <div className="flex items-center gap-2 mr-auto">
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    onClick={() => handleDeleteCustomer(editingCustomer.id, editingCustomer.name)}
                    disabled={busy}
                    className="h-8 px-2.5 text-xs gap-1"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Delete</span>
                  </Button>

                  {editingCustomer.assetCount > 0 ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => handleUnlinkCustomer(editingCustomer.id, editingCustomer.name)}
                      disabled={busy}
                      className="h-8 px-2.5 text-xs gap-1 text-amber-600 hover:bg-amber-500/10"
                    >
                      <Unlink className="h-3.5 w-3.5" />
                      <span>Unlink All</span>
                    </Button>
                  ) : null}
                </div>

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setEditDialogOpen(false)}
                  className="h-8 px-3 text-xs"
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={saveEditCustomer}
                  disabled={busy || !editName.trim()}
                  className="h-8 px-3 text-xs font-semibold"
                >
                  Save Changes
                </Button>
              </DialogFooter>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* Floating selection tray — stays visible while scrolling through hundreds of ASGs */}
      {selected.size > 0 ? (
        <div className="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 w-full max-w-3xl px-4">
          <div className="flex items-center gap-3 rounded-xl border bg-card shadow-2xl px-4 py-3">
            {/* Scrollable chip list */}
            <div className="flex flex-1 items-center gap-1.5 overflow-x-auto min-w-0 py-0.5">
              {selectedTrayItems.slice(0, 8).map((name) => (
                <span key={name} className="shrink-0 rounded-md bg-muted px-2 py-1 text-[11px] font-mono whitespace-nowrap">
                  {name}
                </span>
              ))}
              {selectedTrayItems.length > 8 ? (
                <span className="shrink-0 text-xs text-muted-foreground">+{selectedTrayItems.length - 8} more</span>
              ) : null}
            </div>
            {/* Actions */}
            <div className="flex items-center gap-2 shrink-0 border-l pl-3">
              <span className="text-sm font-semibold text-foreground whitespace-nowrap">{selected.size} selected</span>
              <Button
                size="sm"
                onClick={() => mutate({ op: "link", assetIds: [...selected], customerId: targetCustomer })}
                disabled={busy || !targetCustomer}
                className="bg-primary text-primary-foreground font-semibold"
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
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// ASG Group Table Component
// ---------------------------------------------------------------------------
interface AsgTableProps {
  asgs: AsgGroup[];
  selected: Set<string>;
  targetCustomer: string;
  expandedAsgs: Set<string>;
  onToggleAsg: (asg: AsgGroup) => void;
  onToggleExpandAsg: (key: string) => void;
  onToggleAsset: (id: string) => void;
  onLinkAsg: (asg: AsgGroup, customerId?: string) => void;
  onUnlinkAsg: (asg: AsgGroup) => void;
}

function AsgTable({
  asgs,
  selected,
  targetCustomer,
  expandedAsgs,
  onToggleAsg,
  onToggleExpandAsg,
  onToggleAsset,
  onLinkAsg,
  onUnlinkAsg,
}: AsgTableProps) {
  const allSelected = asgs.length > 0 && asgs.every((g) => g.assetIds.every((id) => selected.has(id)));

  return (
    <table className="w-full text-xs">
      <thead>
        <tr className="border-b bg-muted/20 text-left text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          <th className="py-2.5 pl-4 pr-2 w-8">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={() => {
                if (allSelected) {
                  asgs.forEach((g) => onToggleAsg(g));
                } else {
                  asgs.forEach((g) => {
                    if (!g.assetIds.every((id) => selected.has(id))) onToggleAsg(g);
                  });
                }
              }}
              className="cursor-pointer rounded border"
            />
          </th>
          <th className="py-2.5">Auto Scaling Group / Asset Name</th>
          <th className="py-2.5">Service & Types</th>
          <th className="py-2.5">Region</th>
          <th className="py-2.5">Customer Mapping</th>
          <th className="py-2.5 text-right">Fleet Spend</th>
          <th className="py-2.5 pr-4 text-center">Action</th>
        </tr>
      </thead>
      <tbody className="divide-y">
        {asgs.slice(0, 150).map((asg) => {
          const isSelected = asg.assetIds.every((id) => selected.has(id));
          const isPartiallySelected = !isSelected && asg.assetIds.some((id) => selected.has(id));
          const isExpanded = expandedAsgs.has(asg.key);

          return (
            <tr key={asg.key} className={cn("transition-colors hover:bg-muted/30 align-top", isSelected && "bg-primary/5")}>
              {/* Checkbox */}
              <td className="py-2.5 pl-4 pr-2">
                <input
                  type="checkbox"
                  checked={isSelected}
                  ref={(input) => {
                    if (input) input.indeterminate = isPartiallySelected;
                  }}
                  onChange={() => onToggleAsg(asg)}
                  className="cursor-pointer rounded border"
                  title={`Select all ${asg.instanceCount} instances in this ASG`}
                />
              </td>

              {/* ASG Name & Instance Count */}
              <td className="py-2.5">
                <div className="flex items-start gap-1.5">
                  {asg.instanceCount > 1 ? (
                    <button
                      type="button"
                      onClick={() => onToggleExpandAsg(asg.key)}
                      className="cursor-pointer text-muted-foreground hover:text-foreground mt-0.5"
                    >
                      {isExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                    </button>
                  ) : (
                    <div className="w-3.5 shrink-0" />
                  )}
                  <div>
                    <p className="font-semibold text-foreground text-sm font-mono flex items-center gap-1.5">
                      <Layers className="h-3.5 w-3.5 text-primary shrink-0" />
                      <span>{asg.asgName}</span>
                    </p>
                    <div className="flex items-center gap-1.5 mt-0.5">
                      <Badge variant="secondary" className="text-[10px] font-mono px-1.5 py-0 font-semibold">
                        {asg.instanceCount} instance{asg.instanceCount > 1 ? "s" : ""}
                      </Badge>
                      <span className="text-[11px] text-muted-foreground font-mono truncate max-w-[200px]">
                        {asg.resourceIds[0]}
                        {asg.instanceCount > 1 ? ` +${asg.instanceCount - 1} more` : ""}
                      </span>
                    </div>

                    {/* Expandable Individual Instances */}
                    {isExpanded && asg.assets.length > 0 ? (
                      <div className="mt-2 space-y-1 rounded-md border bg-muted/30 p-2 text-[11px]">
                        <p className="font-semibold uppercase tracking-wider text-muted-foreground text-[10px]">
                          Underlying Instances ({asg.assets.length}):
                        </p>
                        <div className="max-h-40 overflow-y-auto space-y-1 font-mono">
                          {asg.assets.map((inst) => (
                            <div key={inst.id} className="flex items-center justify-between gap-2 border-b border-border/50 pb-1">
                              <label className="flex items-center gap-1.5 cursor-pointer truncate">
                                <input
                                  type="checkbox"
                                  checked={selected.has(inst.id)}
                                  onChange={() => onToggleAsset(inst.id)}
                                  className="rounded border"
                                />
                                <span>{inst.resourceId}</span>
                              </label>
                              <div className="flex items-center gap-2 shrink-0 text-muted-foreground">
                                <span>{inst.resourceType}</span>
                                <span>{fmtCurrency(inst.spend)}</span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                </div>
              </td>

              {/* Service & Types */}
              <td className="py-2.5 text-muted-foreground">
                <span className="font-medium text-foreground block">{asg.service}</span>
                <span className="text-[11px] font-mono">{asg.instanceTypes.join(", ") || "standard"}</span>
              </td>

              {/* Region */}
              <td className="py-2.5 font-mono text-muted-foreground">{asg.region}</td>

              {/* Customer Mapping / Suggested */}
              <td className="py-2.5">
                {asg.customerName && asg.customerId ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="secondary" className="font-semibold">
                      {asg.customerName}
                    </Badge>
                    {asg.source === "asg-inherit" ? (
                      <span className="text-[10px] rounded-full bg-violet-100 text-violet-700 px-1.5 py-0.5 font-medium" title="Automatically inherited from sibling instances in the same ASG">
                        ASG inherited
                      </span>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => onUnlinkAsg(asg)}
                      className="cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      title="Unlink this ASG"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : asg.suggestedCustomerName ? (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      className="text-left text-xs text-primary underline font-medium hover:text-primary/80"
                      onClick={() => onLinkAsg(asg, asg.suggestedCustomerId!)}
                      title={`Link entire ASG (${asg.instanceCount} instances) to ${asg.suggestedCustomerName}`}
                    >
                      Suggested: {asg.suggestedCustomerName}
                    </button>
                  </div>
                ) : (
                  <span className="text-xs text-muted-foreground">Unmapped</span>
                )}
              </td>

              {/* Total ASG Spend */}
              <td className="py-2.5 text-right font-mono font-bold text-foreground">
                {fmtCurrency(asg.totalSpend)}
                <span className="block text-[10px] text-muted-foreground/80 font-normal">
                  ({fmtCurrency(asg.totalSpend / asg.instanceCount)}/ea)
                </span>
              </td>

              {/* Action Button */}
              <td className="py-2.5 pr-4 text-center">
                {asg.customerId ? (
                  <div className="flex items-center justify-center gap-1">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => onLinkAsg(asg, targetCustomer)}
                      disabled={!targetCustomer || targetCustomer === asg.customerId}
                      className="h-7 text-[11px] px-2"
                      title="Reassign ASG to target customer"
                    >
                      Reassign
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => onUnlinkAsg(asg)}
                      className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                      title="Unlink ASG"
                    >
                      <Unlink className="h-3 w-3" />
                    </Button>
                  </div>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => onLinkAsg(asg, targetCustomer)}
                    disabled={!targetCustomer}
                    className="h-7 text-xs font-medium gap-1"
                    title={`Link entire ASG (${asg.instanceCount} instances) to target customer`}
                  >
                    <Link2 className="h-3 w-3" />
                    <span>Link ASG</span>
                  </Button>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

// ---------------------------------------------------------------------------
// Individual Asset Table Component
// ---------------------------------------------------------------------------
interface IndividualTableProps {
  assets: AssetRow[];
  selected: Set<string>;
  onToggleAsset: (id: string) => void;
  onLinkAsset: (id: string, customerId: string) => void;
  onUnlinkAsset: (id: string) => void;
}

function IndividualTable({
  assets,
  selected,
  onToggleAsset,
  onLinkAsset,
  onUnlinkAsset,
}: IndividualTableProps) {
  const allSelected = assets.length > 0 && assets.every((a) => selected.has(a.id));

  return (
    <table className="w-full text-xs">
      <thead>
        <tr className="border-b bg-muted/20 text-left text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          <th className="py-2.5 pl-4 pr-2 w-8">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={() => {
                assets.forEach((a) => onToggleAsset(a.id));
              }}
              className="cursor-pointer rounded border"
            />
          </th>
          <th className="py-2.5">Asset / Instance</th>
          <th className="py-2.5">Type & Service</th>
          <th className="py-2.5">Region</th>
          <th className="py-2.5">Customer</th>
          <th className="py-2.5 pr-4 text-right">Spend</th>
        </tr>
      </thead>
      <tbody className="divide-y">
        {assets.slice(0, 200).map((a) => (
          <tr key={a.id} className={cn("border-b align-top transition-colors hover:bg-muted/30", selected.has(a.id) && "bg-primary/5")}>
            <td className="py-2.5 pl-4 pr-2">
              <input
                type="checkbox"
                checked={selected.has(a.id)}
                onChange={() => onToggleAsset(a.id)}
                className="cursor-pointer rounded border"
              />
            </td>
            <td className="py-2.5">
              <p className="font-semibold text-foreground font-mono">{a.name || a.resourceId}</p>
              <p className="text-[11px] text-muted-foreground font-mono">{a.resourceId}</p>
            </td>
            <td className="py-2.5 text-muted-foreground">
              <span className="font-medium text-foreground block">{a.resourceType || "Instance"}</span>
              <span className="text-[11px]">{a.service}</span>
            </td>
            <td className="py-2.5 font-mono text-muted-foreground">{a.region}</td>
            <td className="py-2.5">
              {a.customerName ? (
                <div className="flex flex-wrap items-center gap-1">
                  <Badge variant="secondary">{a.customerName}</Badge>
                  <button
                    type="button"
                    onClick={() => onUnlinkAsset(a.id)}
                    className="cursor-pointer rounded p-0.5 text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                    title="Unlink this asset"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ) : a.suggestedCustomerName ? (
                <button
                  type="button"
                  className="text-left text-xs text-primary underline"
                  onClick={() => onLinkAsset(a.id, a.suggestedCustomerId!)}
                >
                  Suggested: {a.suggestedCustomerName}
                  <span className="block text-[10px] font-normal text-muted-foreground no-underline">{a.suggestedReason}</span>
                </button>
              ) : (
                <span className="text-xs text-muted-foreground">Unmapped</span>
              )}
            </td>
            <td className="py-2.5 pr-4 text-right font-mono font-bold text-foreground">
              {fmtCurrency(a.spend)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
