"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Banknote, CircleDollarSign, Download, Eye, FileUp, Landmark, Receipt, Trash2, UploadCloud } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MetricCard } from "@/components/metric-card";
import { LoadingChart } from "@/components/charts";
import { SetTitle } from "@/components/set-title";
import { toast } from "sonner";
import { downloadCsv } from "@/lib/csv";
import { fmtCurrency, fmtDate } from "@/lib/format";
import { cn } from "@/lib/utils";

interface Invoice {
  id: string;
  customer: string;
  period: string;
  status: "draft" | "issued" | "paid" | "overdue" | "void";
  planFee: number;
  usageFee: number;
  tax: number;
  total: number;
  currency: string;
  taxRate: number;
  usageCalls: number;
  overageCalls: number;
  includedCalls: number;
  dueDate: string;
  issuedAt: string;
  paidAt: string | null;
  lineItems: Array<{ name: string; amount: number }>;
}

interface VendorInvoice {
  id: string;
  vendor: string;
  vendorKey: string;
  invoiceNo: string;
  period: string;
  currency: string;
  subtotal: number;
  tax: number;
  total: number;
  status: "paid" | "pending" | "overdue" | "void";
  issuedAt: string;
  dueDate: string | null;
  paidAt: string | null;
  lineItems: Array<{ name: string; amount: number }>;
  source: "pdf" | "manual" | "seeded";
  pdfName: string;
  createdAt: string;
}

interface VendorDef {
  key: string;
  name: string;
  currency: string;
}

interface ParsedPreview {
  vendorKey: string;
  invoiceNo: string;
  period: string;
  currency: string;
  subtotal: number;
  tax: number;
  total: number;
  issuedAt: string;
  dueDate: string | null;
  lineItems: Array<{ name: string; amount: number }>;
  confidence: "high" | "medium" | "low";
}

const STATUS_STYLE: Record<string, string> = {
  draft: "bg-slate-500/10 text-slate-600",
  issued: "bg-blue-500/10 text-blue-600",
  paid: "bg-emerald-500/10 text-emerald-600",
  overdue: "bg-red-500/10 text-red-600",
  void: "bg-slate-400/10 text-slate-500",
  pending: "bg-amber-500/10 text-amber-600",
};

type Mode = "customer" | "vendor";

function VendorRegister() {
  const [invoices, setInvoices] = useState<VendorInvoice[]>([]);
  const [vendors, setVendors] = useState<VendorDef[]>([]);
  const [summary, setSummary] = useState({ total: 0, mtd: 0, outstanding: 0, overdueCount: 0, overdueTotal: 0, count: 0 });
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState("all");
  const [vendor, setVendor] = useState("all");
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState<VendorInvoice | null>(null);
  const [importing, setImporting] = useState(false);
  const [preview, setPreview] = useState<{ fileName: string; extracted: ParsedPreview; source: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState<VendorInvoice | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    const params = new URLSearchParams();
    if (status !== "all") params.set("status", status);
    if (vendor !== "all") params.set("vendor", vendor);
    if (q) params.set("q", q);
    fetch("/api/vendor-invoices?" + params.toString())
      .then((r) => r.json())
      .then((d) => {
        setInvoices(d.invoices || []);
        setSummary(d.summary || { total: 0, mtd: 0, outstanding: 0, overdueCount: 0, overdueTotal: 0, count: 0 });
        if (vendors.length === 0) setVendors(d.vendors || []);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [status, vendor, q, vendors.length]);

  useEffect(load, [load]);

  const pickFile = () => fileRef.current?.click();

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setImporting(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/vendor-invoices/import", { method: "POST", body: fd });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Import failed");
      setPreview({ fileName: json.fileName, extracted: json.extracted, source: json.source });
    } catch (err: unknown) {
      toast.error("Import failed", { description: err instanceof Error ? err.message || "" : "" });
    } finally {
      setImporting(false);
    }
  };

  const savePreview = async () => {
    if (!preview) return;
    setSaving(true);
    try {
      const ex = preview.extracted;
      const res = await fetch("/api/vendor-invoices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vendorKey: ex.vendorKey,
          invoiceNo: ex.invoiceNo,
          period: ex.period,
          currency: ex.currency,
          subtotal: ex.subtotal,
          tax: ex.tax,
          total: ex.total,
          issuedAt: ex.issuedAt,
          dueDate: ex.dueDate,
          lineItems: ex.lineItems,
          source: preview.source === "parsed" ? "pdf" : "pdf",
          pdfName: preview.fileName,
        }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Save failed");
      setPreview(null);
      load();
      toast.success("Vendor invoice saved", { description: preview.fileName });
    } catch (err: unknown) {
      toast.error("Save failed", { description: err instanceof Error ? err.message || "" : "" });
    } finally {
      setSaving(false);
    }
  };

  const markPaid = async (inv: VendorInvoice) => {
    await fetch("/api/vendor-invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        vendorKey: inv.vendorKey,
        invoiceNo: inv.invoiceNo,
        period: inv.period,
        currency: inv.currency,
        subtotal: inv.subtotal,
        tax: inv.tax,
        total: inv.total,
        status: "paid",
        issuedAt: inv.issuedAt,
        dueDate: inv.dueDate,
        paidAt: new Date().toISOString(),
        lineItems: inv.lineItems,
        source: inv.source,
        pdfName: inv.pdfName,
      }),
    }).catch(() => {});
    setConfirming(null);
    load();
    toast.success("Invoice marked as paid", { description: inv.invoiceNo });
  };

  const remove = async (id: string) => {
    await fetch("/api/vendor-invoices?id=" + encodeURIComponent(id), { method: "DELETE" }).catch(() => {});
    setSelected(null);
    load();
    toast.success("Invoice removed");
  };

  return (
    <div className="space-y-6">
      <SetTitle title="Invoices" />
      <input ref={fileRef} type="file" accept="application/pdf,.pdf" className="hidden" onChange={onFile} />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard title="Subscription spend (MTD)" value={fmtCurrency(summary.mtd)} sub="vendor invoices this month" icon={CircleDollarSign} iconClass="bg-blue-500/10 text-blue-600" />
        <MetricCard title="Outstanding" value={fmtCurrency(summary.outstanding)} sub="pending + overdue" icon={Banknote} iconClass="bg-amber-500/10 text-amber-600" />
        <MetricCard title="Overdue" value={fmtCurrency(summary.overdueTotal)} sub={`${summary.overdueCount} invoice${summary.overdueCount === 1 ? "" : "s"}`} icon={Landmark} iconClass="bg-red-500/10 text-red-600" />
        <MetricCard title="Invoices on file" value={String(summary.count)} sub="across all vendors" icon={Receipt} iconClass="bg-violet-500/10 text-violet-600" />
      </div>

      <Card>
        <CardContent className="space-y-3 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" className="h-9 gap-1.5" onClick={pickFile} disabled={importing}>
              {importing ? <UploadCloud className="h-4 w-4 animate-pulse" /> : <FileUp className="h-4 w-4" />}
              {importing ? "Parsing…" : "Import PDF invoice"}
            </Button>
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search vendor or invoice #…"
              className="h-9 flex-1 rounded-md border border-input bg-background px-3 text-sm"
            />
            <select value={status} onChange={(e) => setStatus(e.target.value)} className="h-9 rounded-md border border-input bg-background px-3 text-sm">
              <option value="all">All statuses</option>
              <option value="paid">Paid</option>
              <option value="pending">Pending</option>
              <option value="overdue">Overdue</option>
              <option value="void">Void</option>
            </select>
            <select value={vendor} onChange={(e) => setVendor(e.target.value)} className="h-9 rounded-md border border-input bg-background px-3 text-sm">
              <option value="all">All vendors</option>
              {vendors.map((v) => (
                <option key={v.key} value={v.key}>{v.name}</option>
              ))}
            </select>
            <Button
              size="sm"
              variant="outline"
              className="h-9 gap-1.5"
              onClick={() =>
                downloadCsv(
                  "vendor-invoices.csv",
                  invoices.map((i) => ({
                    vendor: i.vendor,
                    invoice_no: i.invoiceNo,
                    period: i.period,
                    status: i.status,
                    subtotal: i.subtotal,
                    tax: i.tax,
                    total: i.total,
                    currency: i.currency,
                  }))
                )
              }
              disabled={invoices.length === 0}
            >
              <Download className="h-4 w-4" /> CSV
            </Button>
          </div>

          {loading ? (
            <LoadingChart height={220} />
          ) : invoices.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">No vendor invoices match the current filters.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="pb-2 pr-4 font-medium">Vendor</th>
                    <th className="pb-2 pr-4 font-medium">Invoice</th>
                    <th className="pb-2 pr-4 font-medium">Period</th>
                    <th className="pb-2 pr-4 font-medium">Status</th>
                    <th className="pb-2 pr-4 text-right font-medium">Subtotal</th>
                    <th className="pb-2 pr-4 text-right font-medium">Tax</th>
                    <th className="pb-2 pr-4 text-right font-medium">Total</th>
                    <th className="pb-2 pr-4 font-medium">Issued</th>
                    <th className="pb-2 font-medium"></th>
                  </tr>
                </thead>
                <tbody>
                  {invoices.map((inv) => (
                    <tr key={inv.id} className="border-b border-border/60 last:border-0">
                      <td className="py-2.5 pr-4 font-medium">{inv.vendor}</td>
                      <td className="py-2.5 pr-4 font-mono text-xs">
                        {inv.invoiceNo}
                        {inv.source === "pdf" ? (
                          <span className="ml-1.5 rounded bg-sky-500/10 px-1 py-0.5 text-[10px] text-sky-600">PDF</span>
                        ) : inv.source === "seeded" ? (
                          <span className="ml-1.5 rounded bg-slate-400/10 px-1 py-0.5 text-[10px] text-slate-500">seeded</span>
                        ) : null}
                      </td>
                      <td className="py-2.5 pr-4 text-muted-foreground">{inv.period}</td>
                      <td className="py-2.5 pr-4">
                        <Badge className={STATUS_STYLE[inv.status] || STATUS_STYLE.draft}>{inv.status}</Badge>
                      </td>
                      <td className="py-2.5 pr-4 text-right text-muted-foreground">{fmtCurrency(inv.subtotal)}</td>
                      <td className="py-2.5 pr-4 text-right text-muted-foreground">{fmtCurrency(inv.tax)}</td>
                      <td className="py-2.5 pr-4 text-right font-semibold">{fmtCurrency(inv.total)}</td>
                      <td className="py-2.5 pr-4 text-muted-foreground">{fmtDate(inv.issuedAt)}</td>
                      <td className="py-2.5 text-right">
                        <Button variant="outline" size="sm" className="h-7 gap-1.5 px-2 text-xs" onClick={() => setSelected(inv)}>
                          <Eye className="h-3.5 w-3.5" /> View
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
        <DialogContent className="max-w-xl">
          {selected ? (
            <>
              <DialogHeader>
                <DialogTitle className="font-mono text-sm">{selected.invoiceNo}</DialogTitle>
                <DialogDescription>
                  {selected.vendor} · {selected.period} · {fmtDate(selected.issuedAt)}
                </DialogDescription>
              </DialogHeader>

              <div className="flex items-center justify-between">
                <Badge className={STATUS_STYLE[selected.status]}>{selected.status}</Badge>
                <span className="text-xs text-muted-foreground">
                  {selected.dueDate ? `Due ${fmtDate(selected.dueDate)} · ` : ""}
                  {selected.currency}
                  {selected.source === "pdf" && selected.pdfName ? ` · ${selected.pdfName}` : ""}
                </span>
              </div>

              <div className="space-y-1.5 rounded-lg border p-4 text-sm">
                {selected.lineItems.map((li, i) => (
                  <div key={i} className="flex items-center justify-between">
                    <span className="text-muted-foreground">{li.name}</span>
                    <span className="font-medium">{fmtCurrency(li.amount)}</span>
                  </div>
                ))}
                <div className="mt-2 flex items-center justify-between border-t pt-2">
                  <span className="font-semibold">Subtotal</span>
                  <span className="font-medium">{fmtCurrency(selected.subtotal)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="font-semibold">Tax</span>
                  <span className="font-medium">{fmtCurrency(selected.tax)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="font-semibold">Total</span>
                  <span className="text-lg font-bold">{fmtCurrency(selected.total)}</span>
                </div>
              </div>

              <DialogFooter>
                {selected.status === "paid" ? (
                  <Button variant="outline" size="sm" disabled>Paid</Button>
                ) : (
                  <Button size="sm" onClick={() => setConfirming(selected)}>Mark paid</Button>
                )}
                <Button variant="outline" size="sm" className="gap-1.5 text-red-600" onClick={() => remove(selected.id)}>
                  <Trash2 className="h-3.5 w-3.5" /> Remove
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={!!preview} onOpenChange={(o) => !o && setPreview(null)}>
        <DialogContent className="max-w-xl">
          {preview ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <FileUp className="h-4 w-4" /> Import {preview.fileName}
                </DialogTitle>
                <DialogDescription>
                  {preview.source === "parsed"
                    ? "Fields extracted from the PDF. Review before saving."
                    : "Could not reliably parse this PDF — preview uses catalog data. Adjust before saving."}
                </DialogDescription>
              </DialogHeader>

              <div className="grid grid-cols-2 gap-3 text-xs">
                {[
                  { label: "Vendor", value: preview.extracted.vendorKey },
                  { label: "Invoice #", value: preview.extracted.invoiceNo },
                  { label: "Period", value: preview.extracted.period },
                  { label: "Issued", value: fmtDate(preview.extracted.issuedAt) },
                  { label: "Subtotal", value: fmtCurrency(preview.extracted.subtotal) },
                  { label: "Tax", value: fmtCurrency(preview.extracted.tax) },
                  { label: "Total", value: fmtCurrency(preview.extracted.total) },
                  { label: "Confidence", value: preview.extracted.confidence },
                ].map((f) => (
                  <div key={f.label} className="rounded-lg bg-muted/50 p-3">
                    <p className="mb-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">{f.label}</p>
                    <p className="font-medium text-foreground">{f.value}</p>
                  </div>
                ))}
              </div>

              <div className="space-y-1 rounded-lg border p-3 text-xs">
                <p className="mb-1 font-medium text-muted-foreground">Line items</p>
                {preview.extracted.lineItems.map((li, i) => (
                  <div key={i} className="flex items-center justify-between">
                    <span>{li.name}</span>
                    <span className="font-medium">{fmtCurrency(li.amount)}</span>
                  </div>
                ))}
              </div>

              <DialogFooter>
                <Button variant="outline" size="sm" onClick={() => setPreview(null)}>Cancel</Button>
                <Button size="sm" onClick={savePreview} disabled={saving}>
                  {saving ? "Saving…" : "Confirm import"}
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={!!confirming} onOpenChange={(o) => !o && setConfirming(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Mark as paid</DialogTitle>
            <DialogDescription>
              {confirming?.invoiceNo} · {confirming?.vendor} · {confirming ? fmtCurrency(confirming.total) : ""}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setConfirming(null)}>Cancel</Button>
            <Button size="sm" onClick={() => confirming && markPaid(confirming)}>Mark paid</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function CustomerInvoices() {
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [summary, setSummary] = useState<{ total: number; outstanding: number; overdue: number }>({ total: 0, outstanding: 0, overdue: 0 });
  const [customers, setCustomers] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState("all");
  const [customer, setCustomer] = useState("all");
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState<Invoice | null>(null);
  const [acting, setActing] = useState(false);

  const load = () => {
    const params = new URLSearchParams();
    if (status !== "all") params.set("status", status);
    if (customer !== "all") params.set("customer", customer);
    if (q) params.set("q", q);
    fetch("/api/invoices?" + params.toString())
      .then((r) => r.json())
      .then((d) => {
        setInvoices(d.invoices || []);
        setSummary(d.summary || { total: 0, outstanding: 0, overdue: 0 });
        if (customers.length === 0) setCustomers(d.customers || []);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  useEffect(load, [status, customer, q, customers.length]);

  const dueDays = useMemo(() => new Map(invoices.map((i) => [i.id, Math.ceil((new Date(i.dueDate + "Z").getTime() - Date.now()) / 86400000)])), [invoices]);

  const act = async (id: string, next: string) => {
    setActing(true);
    try {
      const res = await fetch("/api/invoices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, status: next }),
      });
      if (!res.ok) throw new Error("Update failed");
      toast.success("Invoice marked " + next);
    } catch (err) {
      toast.error("Update failed", { description: String(err) });
    }
    setActing(false);
    setSelected(null);
    load();
  };

  return (
    <div className="space-y-6">
      <SetTitle title="Invoices" />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard title="Outstanding" value={fmtCurrency(summary.outstanding)} sub="issued + overdue" icon={CircleDollarSign} iconClass="bg-blue-500/10 text-blue-600" />
        <MetricCard title="Overdue" value={fmtCurrency(summary.overdue)} sub="past due date" icon={Landmark} iconClass="bg-red-500/10 text-red-600" />
        <MetricCard title="Invoices" value={String(summary.total)} sub="in filtered set" icon={Receipt} iconClass="bg-violet-500/10 text-violet-600" />
        <MetricCard title="Past due" value={String(invoices.filter((i) => i.status === "overdue").length)} sub="in dunning" icon={Banknote} iconClass="bg-amber-500/10 text-amber-600" />
      </div>

      <Card>
        <CardContent className="space-y-3 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search invoice # or customer…"
              className="h-9 flex-1 rounded-md border border-input bg-background px-3 text-sm"
            />
            <select value={status} onChange={(e) => setStatus(e.target.value)} className="h-9 rounded-md border border-input bg-background px-3 text-sm">
              <option value="all">All statuses</option>
              <option value="issued">Issued</option>
              <option value="paid">Paid</option>
              <option value="overdue">Overdue</option>
              <option value="draft">Draft</option>
              <option value="void">Void</option>
            </select>
            <select value={customer} onChange={(e) => setCustomer(e.target.value)} className="h-9 rounded-md border border-input bg-background px-3 text-sm">
              <option value="all">All customers</option>
              {customers.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <Button
              size="sm"
              variant="outline"
              className="h-9 gap-1.5"
              onClick={() =>
                downloadCsv(
                  "invoices.csv",
                  invoices.map((i) => ({
                    invoice_id: i.id,
                    customer: i.customer,
                    period: i.period,
                    status: i.status,
                    plan_fee: i.planFee,
                    usage_fee: i.usageFee,
                    tax: i.tax,
                    total: i.total,
                    currency: i.currency,
                    due_date: i.dueDate,
                  }))
                )
              }
              disabled={invoices.length === 0}
            >
              <Download className="h-4 w-4" /> CSV
            </Button>
          </div>

          {loading ? (
            <LoadingChart height={220} />
          ) : invoices.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">No invoices match the current filters.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="pb-2 pr-4 font-medium">Invoice</th>
                    <th className="pb-2 pr-4 font-medium">Customer</th>
                    <th className="pb-2 pr-4 font-medium">Period</th>
                    <th className="pb-2 pr-4 font-medium">Status</th>
                    <th className="pb-2 pr-4 text-right font-medium">Plan</th>
                    <th className="pb-2 pr-4 text-right font-medium">Usage</th>
                    <th className="pb-2 pr-4 text-right font-medium">Tax</th>
                    <th className="pb-2 pr-4 text-right font-medium">Total</th>
                    <th className="pb-2 pr-4 font-medium">Due</th>
                    <th className="pb-2 font-medium"></th>
                  </tr>
                </thead>
                <tbody>
                  {invoices.map((inv) => (
                    <tr key={inv.id} className="border-b border-border/60 last:border-0">
                      <td className="py-2.5 pr-4 font-mono text-xs">{inv.id}</td>
                      <td className="py-2.5 pr-4 font-medium">{inv.customer}</td>
                      <td className="py-2.5 pr-4 text-muted-foreground">{inv.period}</td>
                      <td className="py-2.5 pr-4">
                        <Badge className={STATUS_STYLE[inv.status] || STATUS_STYLE.draft}>{inv.status}</Badge>
                      </td>
                      <td className="py-2.5 pr-4 text-right">{fmtCurrency(inv.planFee)}</td>
                      <td className="py-2.5 pr-4 text-right text-muted-foreground">{fmtCurrency(inv.usageFee)}</td>
                      <td className="py-2.5 pr-4 text-right text-muted-foreground">{fmtCurrency(inv.tax)}</td>
                      <td className="py-2.5 pr-4 text-right font-semibold">{fmtCurrency(inv.total)}</td>
                      <td className="py-2.5 pr-4">
                        <span className={cn("text-xs", inv.status === "overdue" ? "font-semibold text-red-600" : "text-muted-foreground")}>
                          {fmtDate(inv.dueDate)}
                          {inv.status === "overdue" ? ` (${dueDays.get(inv.id) || 0}d past)` : ""}
                        </span>
                      </td>
                      <td className="py-2.5 text-right">
                        <Button variant="outline" size="sm" className="h-7 gap-1.5 px-2 text-xs" onClick={() => setSelected(inv)}>
                          <Eye className="h-3.5 w-3.5" /> View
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
        <DialogContent className="max-w-xl">
          {selected ? (
            <>
              <DialogHeader>
                <DialogTitle className="font-mono text-sm">{selected.id}</DialogTitle>
                <DialogDescription>
                  {selected.customer} · {selected.period} · {fmtDate(selected.issuedAt)}
                </DialogDescription>
              </DialogHeader>

              <div className="flex items-center justify-between">
                <Badge className={STATUS_STYLE[selected.status]}>{selected.status}</Badge>
                <span className="text-xs text-muted-foreground">
                  Due {fmtDate(selected.dueDate)} · {selected.currency}
                </span>
              </div>

              <div className="space-y-1.5 rounded-lg border p-4 text-sm">
                {selected.lineItems.map((li, i) => (
                  <div key={i} className="flex items-center justify-between">
                    <span className="text-muted-foreground">{li.name}</span>
                    <span className="font-medium">{li.amount ? fmtCurrency(li.amount) : "—"}</span>
                  </div>
                ))}
                <div className="mt-2 flex items-center justify-between border-t pt-2">
                  <span className="font-semibold">Total due</span>
                  <span className="text-lg font-bold">{fmtCurrency(selected.total)}</span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs text-muted-foreground">
                <div className="rounded-lg bg-muted/50 p-3">
                  <p className="font-medium text-foreground">Usage</p>
                  <p>{(selected.usageCalls / 1e6).toFixed(1)}M calls · {(selected.overageCalls / 1e6).toFixed(1)}M overage</p>
                </div>
                <div className="rounded-lg bg-muted/50 p-3">
                  <p className="font-medium text-foreground">Payment</p>
                  <p>{selected.paidAt ? `Paid ${fmtDate(selected.paidAt)}` : selected.status === "overdue" ? "Payment past due" : "Awaiting payment"}</p>
                </div>
              </div>

              <DialogFooter>
                <Button variant="outline" size="sm" className="gap-1.5" disabled>
                  <Download className="h-3.5 w-3.5" /> PDF
                </Button>
                {selected.status === "paid" ? (
                  <Button variant="outline" size="sm" disabled>Paid</Button>
                ) : selected.status === "void" ? (
                  <Button variant="outline" size="sm" disabled>Voided</Button>
                ) : (
                  <>
                    <Button variant="outline" size="sm" className="text-red-600" onClick={() => act(selected.id, "void")} disabled={acting}>
                      Void
                    </Button>
                    <Button size="sm" onClick={() => act(selected.id, "paid")} disabled={acting}>
                      Mark paid
                    </Button>
                  </>
                )}
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default function InvoicesPage() {
  const [mode, setMode] = useState<Mode>("customer");

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold tracking-tight">Invoices</h1>
        <p className="text-sm text-muted-foreground">
          Customer billing (money in) and subscription invoices you pay (money out)
        </p>
      </div>

      <div className="flex w-fit items-center gap-1 rounded-lg border bg-muted/40 p-1">
        {(
          [
            { key: "customer", label: "Customer billing" },
            { key: "vendor", label: "Vendor subscriptions" },
          ] as Array<{ key: Mode; label: string }>
        ).map((t) => (
          <button
            key={t.key}
            onClick={() => setMode(t.key)}
            className={cn(
              "cursor-pointer rounded-md px-4 py-1.5 text-sm font-medium transition-colors",
              mode === t.key ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {mode === "customer" ? <CustomerInvoices /> : <VendorRegister />}
    </div>
  );
}
