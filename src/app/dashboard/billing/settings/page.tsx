"use client";

import { useEffect, useState } from "react";
import { Save, SlidersHorizontal } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { LoadingChart } from "@/components/charts";

const PLAN_ROWS = [
  { plan: "Enterprise", base: 45000, included: "50M", overage: "$0.85 / 1k" },
  { plan: "Business", base: 22000, included: "25M", overage: "$1.00 / 1k" },
  { plan: "Pro", base: 9000, included: "10M", overage: "$1.30 / 1k" },
];

const FIELDS: Array<{ key: string; label: string; type: string; hint: string }> = [
  { key: "default_currency", label: "Default currency", type: "text", hint: "ISO code used on invoices" },
  { key: "payment_terms_days", label: "Payment terms", type: "number", hint: "Days from issue to due date" },
  { key: "late_fee_pct", label: "Late fee", type: "number", hint: "% applied on overdue invoices" },
  { key: "invoice_prefix", label: "Invoice prefix", type: "text", hint: "Prepended to invoice numbers" },
];

export default function BillingSettingsPage() {
  const [config, setConfig] = useState<Record<string, string> | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    fetch("/api/billing/config")
      .then((r) => r.json())
      .then((d) => setConfig(d.config || {}))
      .catch(() => {});
  }, []);

  const set = (key: string, value: string) => {
    setConfig((c) => ({ ...(c || {}), [key]: value }));
    setSaved(false);
  };

  const save = async () => {
    setSaving(true);
    await fetch("/api/billing/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(config),
    }).catch(() => {});
    setSaving(false);
    setSaved(true);
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Billing settings</h1>
          <p className="text-sm text-muted-foreground">Invoicing, tax and dunning configuration</p>
        </div>
        <Button size="sm" className="gap-1.5" onClick={save} disabled={saving || !config}>
          <Save className="h-4 w-4" />
          {saving ? "Saving…" : saved ? "Saved" : "Save changes"}
        </Button>
      </div>

      {!config ? (
        <LoadingChart height={220} />
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2">
                <SlidersHorizontal className="h-4 w-4" /> Invoicing & payments
              </CardTitle>
              <CardDescription>Defaults applied when invoices are generated</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {FIELDS.map((f) => (
                <div key={f.key}>
                  <label className="mb-1 block text-xs font-medium text-muted-foreground">{f.label}</label>
                  <Input
                    type={f.type}
                    value={config[f.key] ?? ""}
                    onChange={(e) => set(f.key, e.target.value)}
                    className="h-9"
                  />
                  <p className="mt-1 text-[11px] text-muted-foreground">{f.hint}</p>
                </div>
              ))}
              <label className="flex items-center justify-between rounded-lg border border-border/60 px-3 py-2.5">
                <span>
                  <span className="block text-sm font-medium">Tax inclusive pricing</span>
                  <span className="block text-[11px] text-muted-foreground">Include tax in quoted plan fees</span>
                </span>
                <input
                  type="checkbox"
                  checked={config.tax_inclusive === "true"}
                  onChange={(e) => set("tax_inclusive", e.target.checked ? "true" : "false")}
                  className="h-4 w-4 accent-primary"
                />
              </label>
              <label className="flex items-center justify-between rounded-lg border border-border/60 px-3 py-2.5">
                <span>
                  <span className="block text-sm font-medium">Dunning</span>
                  <span className="block text-[11px] text-muted-foreground">Automated payment reminders on overdue invoices</span>
                </span>
                <input
                  type="checkbox"
                  checked={config.dunning_enabled === "true"}
                  onChange={(e) => set("dunning_enabled", e.target.checked ? "true" : "false")}
                  className="h-4 w-4 accent-primary"
                />
              </label>
              <div>
                <label className="mb-1 block text-xs font-medium text-muted-foreground">Reminder schedule (days past due)</label>
                <Input value={config.dunning_reminders ?? "[7,15,25]"} onChange={(e) => set("dunning_reminders", e.target.value)} className="h-9" />
                <p className="mt-1 text-[11px] text-muted-foreground">JSON array — a reminder fires on each day</p>
              </div>
            </CardContent>
          </Card>

          <div className="space-y-6">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle>Rate cards</CardTitle>
                <CardDescription>Current plan pricing — usage above the included volume is billed per 1k calls</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="space-y-2.5">
                  {PLAN_ROWS.map((p) => (
                    <div key={p.plan} className="flex items-center justify-between rounded-lg border border-border/60 px-3 py-2.5">
                      <div>
                        <p className="text-sm font-semibold">{p.plan}</p>
                        <p className="text-[11px] text-muted-foreground">{p.included} calls included</p>
                      </div>
                      <div className="text-right">
                        <p className="text-sm font-bold">${p.base.toLocaleString()}/mo</p>
                        <p className="text-[11px] text-muted-foreground">{p.overage} overage</p>
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle>Tax rates by region</CardTitle>
                <CardDescription>Applied to plan + usage fees when invoicing</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex flex-wrap gap-2">
                  {[
                    { region: "us-east-1", rate: "8%" },
                    { region: "us-west-2", rate: "8%" },
                    { region: "eu-west-1", rate: "20%" },
                    { region: "eu-central-1", rate: "20%" },
                    { region: "ap-south-1", rate: "18%" },
                  ].map((t) => (
                    <Badge key={t.region} className="bg-slate-500/10 px-2.5 py-1 text-slate-600">
                      {t.region} · {t.rate}
                    </Badge>
                  ))}
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
