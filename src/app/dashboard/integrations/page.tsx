"use client";

import { useEffect, useState } from "react";
import { Plug, Save } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LoadingChart } from "@/components/charts";
import { fmtDate } from "@/lib/format";

interface Integration {
  id: string;
  name: string;
  description: string;
  fields: string[];
  connected: boolean;
  configuredAt: string | null;
  config: Record<string, string>;
}

export default function IntegrationsPage() {
  const [integrations, setIntegrations] = useState<Integration[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Integration | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const res = await fetch("/api/integrations");
      setIntegrations((await res.json()).integrations || []);
    } catch {
      setIntegrations([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  function openEdit(it: Integration) {
    setEditing(it);
    setForm({});
  }

  async function save() {
    if (!editing) return;
    setSaving(true);
    try {
      const res = await fetch("/api/integrations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: editing.id, config: form }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Save failed");
      toast.success(`${editing.name} connected`);
      setEditing(null);
      load();
    } catch (e: unknown) {
      toast.error("Failed to connect", { description: e instanceof Error ? e.message : "Unknown error" });
    } finally {
      setSaving(false);
    }
  }

  async function disconnect(id: string) {
    try {
      await fetch("/api/integrations?id=" + id, { method: "DELETE" });
      toast.success("Integration disconnected");
      load();
    } catch {
      toast.error("Disconnect failed");
    }
  }

  const connectedCount = integrations.filter((i) => i.connected).length;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold tracking-tight">Integrations</h1>
        <p className="text-sm text-muted-foreground">
          Wire alerts and notifications to the tools your team already uses
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {loading ? (
          <Card className="sm:col-span-2 lg:col-span-3"><LoadingChart height={120} /></Card>
        ) : (
          integrations.map((it) => (
            <Card key={it.id} className="flex flex-col">
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-base">{it.name}</CardTitle>
                  <Badge variant={it.connected ? "default" : "outline"}>{it.connected ? "Connected" : "Not connected"}</Badge>
                </div>
                <CardDescription>{it.description}</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-1 flex-col justify-end gap-3">
                <p className="text-xs text-muted-foreground">
                  {it.connected
                    ? it.configuredAt
                      ? `Configured ${fmtDate(it.configuredAt)}`
                      : "Configured"
                    : "No configuration yet"}
                </p>
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => openEdit(it)}>
                    <Plug className="h-3.5 w-3.5" /> {it.connected ? "Reconfigure" : "Connect"}
                  </Button>
                  {it.connected ? (
                    <Button size="sm" variant="outline" onClick={() => disconnect(it.id)}>
                      Disconnect
                    </Button>
                  ) : null}
                </div>
              </CardContent>
            </Card>
          ))
        )}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Integration status</CardTitle>
          <CardDescription>
            {connectedCount} of {integrations.length} integrations active. Deliveries are
            retried with exponential backoff and deduplicated against active alerts.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-3">
          <Stat label="Active integrations" value={String(connectedCount)} />
          <Stat label="Configured channels" value={String(integrations.length)} />
          <Stat label="Last delivery" value="—" />
        </CardContent>
      </Card>

      <Dialog open={!!editing} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Connect {editing?.name}</DialogTitle>
            <DialogDescription>{editing?.description}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            {(editing?.fields || []).map((f) => (
              <div key={f} className="space-y-1.5">
                <Label htmlFor={"f-" + f}>{f.replace(/_/g, " ")}</Label>
                <Input
                  id={"f-" + f}
                  value={form[f] || ""}
                  onChange={(e) => setForm((prev) => ({ ...prev, [f]: e.target.value }))}
                  placeholder={f.includes("url") ? "https://…" : f.includes("key") ? "••••••••" : "value"}
                  type={f.includes("key") || f.includes("secret") ? "password" : "text"}
                />
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button onClick={save} disabled={saving}>
              <Save className="h-4 w-4" /> {saving ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border p-3">
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="mt-0.5 text-xl font-bold">{value}</p>
    </div>
  );
}
