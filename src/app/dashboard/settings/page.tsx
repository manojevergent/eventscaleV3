"use client";

import { useCallback, useEffect, useState } from "react";
import { Activity, Cloud, Database, Mail, Plus, RefreshCw, Save, Trash2, Users, UserPlus, Wand2 } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LoadingChart } from "@/components/charts";
import { fmtDateTime } from "@/lib/format";
import { PROVIDER_LABEL } from "@/lib/use-account";
import { cn } from "@/lib/utils";

interface Account {
  id: string;
  provider: string;
  name: string;
  status: string;
  lastSyncAt: string | null;
  config: Record<string, unknown>;
}

interface AppUser {
  id: string;
  name: string;
  role: string;
  label?: string;
}

const ROLES = [
  { value: "admin", label: "Platform Admin (Full Access)" },
  { value: "finance", label: "Finance (Cost & Billing)" },
  { value: "capacity_planner", label: "Capacity Planner (Infra & Capacity)" },
  { value: "viewer", label: "Viewer (Read-Only)" },
];

const PROVIDERS = ["aws", "gcp", "azure"];

const FIELD_DEFS: Record<string, Array<{ key: string; label: string; type?: string; placeholder?: string; secret?: boolean }>> = {
  aws: [
    { key: "accessKeyId", label: "Access Key ID", placeholder: "AKIA…" },
    { key: "secretAccessKey", label: "Secret Access Key", type: "password", secret: true },
    { key: "sessionToken", label: "Session Token (optional)", type: "password", secret: true },
    { key: "roleArn", label: "Assume role ARN (optional)", placeholder: "arn:aws:iam::…:role/…" },
    { key: "regions", label: "Regions (comma separated)", placeholder: "us-east-1, eu-west-1" },
  ],
  gcp: [
    { key: "projectId", label: "Project ID", placeholder: "my-project-123" },
    { key: "clientEmail", label: "Service account email", placeholder: "sa@project.iam.gserviceaccount.com" },
    { key: "privateKey", label: "Private key", type: "password", secret: true, placeholder: "-----BEGIN PRIVATE KEY-----…" },
    { key: "regions", label: "Regions (comma separated)", placeholder: "us-central1, europe-west1" },
  ],
  azure: [
    { key: "tenantId", label: "Tenant ID" },
    { key: "clientId", label: "Client ID" },
    { key: "clientSecret", label: "Client secret", type: "password", secret: true },
    { key: "subscriptionId", label: "Subscription ID" },
  ],
};

const RETENTION_FIELDS: Array<{ key: string; label: string; suffix: string }> = [
  { key: "metricsDays", label: "New Relic metrics", suffix: "days" },
  { key: "costDays", label: "Cost ledger", suffix: "days" },
  { key: "assetsDays", label: "Infrastructure assets", suffix: "days" },
  { key: "logsDays", label: "Logs", suffix: "days" },
  { key: "tracesDays", label: "Traces", suffix: "days" },
];

export default function SettingsPage() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [provider, setProvider] = useState("aws");
  const [name, setName] = useState("");
  const [form, setForm] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [scanningId, setScanningId] = useState<string | null>(null);
  const [scrapeIntervalHours, setScrapeIntervalHours] = useState<number>(6);
  const [scrapeIntervalEnvOverride, setScrapeIntervalEnvOverride] = useState(false);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [retention, setRetention] = useState<Record<string, number>>({});
  const [retentionSaving, setRetentionSaving] = useState(false);
  const [smtp, setSmtp] = useState<Record<string, string>>({});
  const [smtpSaving, setSmtpSaving] = useState(false);
  const [smtpLoaded, setSmtpLoaded] = useState(false);

  // New Relic traffic source state
  const [nr, setNr] = useState<{ connected: boolean; name?: string; config?: { accountId?: string; region?: string } }>({ connected: false });
  const [nrForm, setNrForm] = useState({ apiKey: "", accountId: "", region: "us" });
  const [nrSaving, setNrSaving] = useState(false);

  // Users & Groups state
  const [users, setUsers] = useState<AppUser[]>([]);
  const [usersLoading, setUsersLoading] = useState(true);
  const [userDialogOpen, setUserDialogOpen] = useState(false);
  const [userForm, setUserForm] = useState({ name: "", password: "", role: "viewer", label: "" });
  const [userSaving, setUserSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/providers");
      setAccounts((await res.json()).accounts || []);
    } catch {
      setAccounts([]);
    } finally {
      setLoading(false);
    }
    try {
      const sr = await fetch("/api/scrape/schedule");
      const sj = await sr.json();
      if (sj.ok) {
        setScrapeIntervalHours(sj.intervalHours ?? 6);
        setScrapeIntervalEnvOverride(!!sj.envOverride);
      }
    } catch {}
  }, []);

  const loadUsers = useCallback(async () => {
    setUsersLoading(true);
    try {
      const res = await fetch("/api/users");
      const json = await res.json();
      if (json.ok) setUsers(json.users || []);
    } catch {
      setUsers([]);
    } finally {
      setUsersLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    loadUsers();
    fetch("/api/newrelic/connection")
      .then((r) => r.json())
      .then((j) => setNr({ connected: Boolean(j.connected), name: j.name, config: j.config }))
      .catch(() => {});
  }, [load, loadUsers]);

  async function saveUser() {
    setUserSaving(true);
    try {
      const res = await fetch("/api/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(userForm),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Failed to create user");
      toast.success("User created successfully");
      setUserDialogOpen(false);
      setUserForm({ name: "", password: "", role: "viewer", label: "" });
      loadUsers();
    } catch (e: unknown) {
      toast.error("Failed to create user", { description: e instanceof Error ? e.message : "Unknown error" });
    } finally {
      setUserSaving(false);
    }
  }

  async function removeUser(id: string, name: string) {
    if (!confirm(`Delete user "${name}"?`)) return;
    try {
      const res = await fetch("/api/users?id=" + id, { method: "DELETE" });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Failed to delete user");
      toast.success("User removed");
      loadUsers();
    } catch (e: unknown) {
      toast.error("Remove failed", { description: e instanceof Error ? e.message : "Unknown error" });
    }
  }

  useEffect(() => {
    let cancelled = false;
    fetch("/api/settings/retention")
      .then((r) => r.json())
      .then((json) => !cancelled && setRetention(json.config || {}))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/settings")
      .then((r) => r.json())
      .then((json) => {
        if (cancelled) return;
        const cfg = json.config || {};
        setSmtp({
          smtp_host: cfg.smtp_host || "",
          smtp_port: cfg.smtp_port || "587",
          smtp_user: cfg.smtp_user || "",
          smtp_pass: cfg.smtp_pass || "",
          smtp_from: cfg.smtp_from || "",
        });
        setSmtpLoaded(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  async function saveRetention() {
    setRetentionSaving(true);
    try {
      const res = await fetch("/api/settings/retention", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(retention),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.skipped?.length ? "Some tables failed to update: " + json.skipped.join(", ") : "Failed to save");
      setRetention(json.config);
      toast.success("Retention applied", { description: "ClickHouse TTL policies updated." });
    } catch (e: unknown) {
      toast.error("Retention update failed", { description: e instanceof Error ? e.message : "Unknown error" });
    } finally {
      setRetentionSaving(false);
    }
  }

  async function saveNr() {
    setNrSaving(true);
    try {
      const res = await fetch("/api/newrelic/connection", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(nrForm),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Failed to link New Relic");
      toast.success("New Relic linked", { description: "Traffic correlation will use live NRQL data." });
      setNrForm({ apiKey: "", accountId: "", region: nrForm.region });
      const st = await (await fetch("/api/newrelic/connection")).json();
      setNr({ connected: Boolean(st.connected), name: st.name, config: st.config });
    } catch (e: unknown) {
      toast.error("Failed to link New Relic", { description: e instanceof Error ? e.message : "Unknown error" });
    } finally {
      setNrSaving(false);
    }
  }

  async function disconnectNr() {
    if (!confirm("Unlink New Relic? Event traffic correlation will fall back to the ingested metrics ledger.")) return;
    try {
      await fetch("/api/newrelic/connection", { method: "DELETE" });
      toast.success("New Relic unlinked");
      setNr({ connected: false });
    } catch {
      toast.error("Unlink failed");
    }
  }

  async function saveSmtp() {
    setSmtpSaving(true);
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ config: smtp }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error("Failed to save SMTP settings");
      toast.success("Email settings saved", { description: "Scheduled reports will use this SMTP transport." });
    } catch (e: unknown) {
      toast.error("Save failed", { description: e instanceof Error ? e.message : "Unknown error" });
    } finally {
      setSmtpSaving(false);
    }
  }

  function openAdd(p: string) {
    setProvider(p);
    setName("");
    setForm({});
    setDialogOpen(true);
  }

  async function saveAccount() {
    setSaving(true);
    const config: Record<string, unknown> = { ...form };
    if (config.regions && typeof config.regions === "string") {
      config.regions = config.regions.split(",").map((r) => r.trim()).filter(Boolean);
    }
    for (const k of ["accessKeyId", "secretAccessKey", "sessionToken", "apiKey", "privateKey", "clientEmail"]) {
      if (!config[k]) delete config[k];
    }
    try {
      const res = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider, name: name || provider + " account", demo: false, config }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Failed to save account");
      toast.success("Provider account connected");
      setDialogOpen(false);
      load();
    } catch (e: unknown) {
      toast.error("Failed to save", { description: e instanceof Error ? e.message : "Unknown error" });
    } finally {
      setSaving(false);
    }
  }

  async function scan(id: string) {
    setScanningId(id);
    try {
      const res = await fetch("/api/scrape", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: id }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Scan failed");
      const costErr = json.summary?.costError as string | undefined;
      if (costErr) {
        toast.warning("Cost sync failed", { description: costErr, duration: 10000 });
      } else {
        toast.success("Scan complete", { description: `${json.summary?.assets ?? 0} assets discovered` });
      }
      load();
    } catch (e: unknown) {
      toast.error("Scan failed", { description: e instanceof Error ? e.message : "Unknown error" });
    } finally {
      setScanningId(null);
    }
  }

  async function remove(id: string, name: string) {
    if (!confirm(`Delete account "${name}"? This disables it.`)) return;
    try {
      await fetch("/api/providers?id=" + id, { method: "DELETE" });
      toast.success("Account removed");
      load();
    } catch {
      toast.error("Remove failed");
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold tracking-tight">Settings</h1>
        <p className="text-sm text-muted-foreground">Provider accounts, credentials and data retention</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Database className="h-4 w-4 text-primary" /> Cloud provider accounts
          </CardTitle>
          <CardDescription>
            AWS, GCP, Azure and Kubernetes accounts used for cost and capacity data. Connect real
            credentials for live discovery.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {loading ? (
            <LoadingChart height={140} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                    <th className="px-3 py-2 font-medium">Name</th>
                    <th className="px-3 py-2 font-medium">Provider</th>
                    <th className="px-3 py-2 font-medium">Mode</th>
                    <th className="px-3 py-2 font-medium">Status</th>
                    <th className="px-3 py-2 font-medium">Last sync</th>
                    <th className="px-3 py-2 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {accounts.map((a) => (
                    <tr key={a.id} className="border-b">
                      <td className="px-3 py-2 font-medium">{a.name}</td>
                      <td className="px-3 py-2"><Badge variant="secondary">{PROVIDER_LABEL[a.provider] || a.provider}</Badge></td>
                      <td className="px-3 py-2 text-muted-foreground">{a.config?.demo ? "Demo" : "Live"}</td>
                      <td className="px-3 py-2">
                        <Badge variant={["error", "cost-error", "credential-error"].includes(a.status) ? "destructive" : a.status === "connected" ? "default" : "secondary"}>
                          {a.status === "cost-error" ? "cost sync failed" : a.status}
                        </Badge>
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">{fmtDateTime(a.lastSyncAt)}</td>
                      <td className="px-3 py-2">
                        <div className="flex justify-end gap-1.5">
                          <Button size="sm" variant="ghost" onClick={() => scan(a.id)} disabled={scanningId === a.id}>
                            <RefreshCw className={scanningId === a.id ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} /> Scan
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => remove(a.id, a.name)}>
                            <Trash2 className="h-3.5 w-3.5 text-red-500" /> Remove
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {PROVIDERS.map((p) => (
              <Button key={p} variant="outline" size="sm" onClick={() => openAdd(p)}>
                <Plus className="h-3.5 w-3.5" /> Add {PROVIDER_LABEL[p]}
              </Button>
            ))}
          </div>

          {/* Auto-scrape schedule */}
          <div className="border-t pt-4 mt-2">
            <div className="flex flex-wrap items-center gap-3">
              <div>
                <p className="text-sm font-medium">Auto-sync interval</p>
                <p className="text-xs text-muted-foreground">Scrape all accounts automatically at this interval. Fetches cost + CloudWatch metrics.</p>
              </div>
              <div className="ml-auto flex items-center gap-2">
                {scrapeIntervalEnvOverride && (
                  <span className="text-[10px] text-amber-600 font-medium">Set by SCRAPE_INTERVAL_HOURS env var</span>
                )}
                <select
                  className="h-8 rounded-md border border-input bg-background px-2 text-sm outline-none disabled:opacity-50"
                  value={scrapeIntervalHours}
                  disabled={scrapeIntervalEnvOverride || savingSchedule}
                  onChange={async (e) => {
                    const hours = Number(e.target.value);
                    setScrapeIntervalHours(hours);
                    setSavingSchedule(true);
                    try {
                      const res = await fetch("/api/scrape/schedule", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ intervalHours: hours }),
                      });
                      const json = await res.json();
                      if (!json.ok) throw new Error(json.error);
                    } catch {
                      /* ignore */
                    } finally {
                      setSavingSchedule(false);
                    }
                  }}
                >
                  <option value={0}>Off (manual only)</option>
                  <option value={1}>Every 1 hour</option>
                  <option value={2}>Every 2 hours</option>
                  <option value={4}>Every 4 hours</option>
                  <option value={6}>Every 6 hours (default)</option>
                  <option value={12}>Every 12 hours</option>
                  <option value={24}>Every 24 hours</option>
                </select>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-col gap-3 space-y-0 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-violet-600" /> New Relic — traffic source
            </CardTitle>
            <CardDescription>
              New Relic is not a cloud account. It is linked here and used only to correlate event
              traffic (expected vs received, response times) via live NRQL.
            </CardDescription>
          </div>
          <Badge variant={nr.connected ? "default" : "outline"}>{nr.connected ? "Linked" : "Not linked"}</Badge>
        </CardHeader>
        <CardContent className="space-y-4">
          {nr.connected ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-violet-500/30 bg-violet-500/5 p-3 text-sm">
              <div>
                <p className="font-medium">{nr.name || "New Relic"}</p>
                <p className="text-xs text-muted-foreground">
                  Account {nr.config?.accountId || "—"} · region {nr.config?.region || "us"}
                </p>
              </div>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={() => setNr({ connected: false })}>
                  Re-link
                </Button>
                <Button size="sm" variant="destructive" onClick={disconnectNr}>
                  <Trash2 className="h-3.5 w-3.5" /> Unlink
                </Button>
              </div>
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="nr-key">API key (INGEST-type)</Label>
                <Input id="nr-key" type="password" placeholder="NRAK-…" value={nrForm.apiKey} onChange={(e) => setNrForm((p) => ({ ...p, apiKey: e.target.value }))} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="nr-acc">Account ID</Label>
                <Input id="nr-acc" placeholder="1234567" value={nrForm.accountId} onChange={(e) => setNrForm((p) => ({ ...p, accountId: e.target.value }))} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="nr-region">Region</Label>
                <select
                  id="nr-region"
                  value={nrForm.region}
                  onChange={(e) => setNrForm((p) => ({ ...p, region: e.target.value }))}
                  className="h-9 w-full cursor-pointer rounded-md border border-border bg-background px-3 text-sm"
                >
                  <option value="us">us</option>
                  <option value="eu">eu</option>
                </select>
              </div>
              <div className="sm:col-span-3">
                <Button size="sm" onClick={saveNr} disabled={nrSaving || !nrForm.apiKey || !nrForm.accountId}>
                  <Activity className="h-3.5 w-3.5" /> {nrSaving ? "Linking…" : "Link New Relic"}
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-col gap-3 space-y-0 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Users className="h-4 w-4 text-primary" /> Users &amp; Groups
            </CardTitle>
            <CardDescription>
              Local admin and team users. Assign roles (groups) to control platform permissions.
            </CardDescription>
          </div>
          <Button size="sm" onClick={() => setUserDialogOpen(true)} className="gap-2">
            <UserPlus className="h-3.5 w-3.5" /> Add User
          </Button>
        </CardHeader>
        <CardContent>
          {usersLoading ? (
            <LoadingChart height={100} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                    <th className="px-3 py-2 font-medium">Username</th>
                    <th className="px-3 py-2 font-medium">Full Name / Label</th>
                    <th className="px-3 py-2 font-medium">Role / Group</th>
                    <th className="px-3 py-2 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <tr key={u.id} className="border-b">
                      <td className="px-3 py-2 font-medium">{u.name}</td>
                      <td className="px-3 py-2 text-muted-foreground">{u.label || "—"}</td>
                      <td className="px-3 py-2">
                        <Badge variant="outline" className="capitalize">{u.role.replace("_", " ")}</Badge>
                      </td>
                      <td className="px-3 py-2 text-right">
                        {u.name !== "admin" ? (
                          <Button size="sm" variant="ghost" onClick={() => removeUser(u.id, u.name)}>
                            <Trash2 className="h-3.5 w-3.5 text-red-500" /> Remove
                          </Button>
                        ) : (
                          <span className="text-xs text-muted-foreground">Protected</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-col gap-3 space-y-0 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Wand2 className="h-4 w-4 text-violet-600" /> Data retention
            </CardTitle>
            <CardDescription>
              Configurable retention windows. Saved values are applied to ClickHouse TTL policies on the raw tables.
            </CardDescription>
          </div>
          <Button size="sm" onClick={saveRetention} disabled={retentionSaving}>
            <Save className="h-3.5 w-3.5" /> {retentionSaving ? "Applying…" : "Apply retention"}
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 pb-2 border-b text-xs text-muted-foreground">
            <span className="font-semibold text-foreground">Quick Cost Ledger Presets:</span>
            {[
              { label: "1 Month (30d)", days: 30 },
              { label: "3 Months (90d)", days: 90 },
              { label: "6 Months (180d)", days: 180 },
              { label: "1 Year (365d)", days: 365 },
              { label: "2 Years (730d)", days: 730 },
              { label: "3 Years (1095d)", days: 1095 },
              { label: "5 Years (1825d)", days: 1825 },
              { label: "10 Years (3650d)", days: 3650 },
            ].map((p) => (
              <button
                key={p.days}
                type="button"
                onClick={() => setRetention((prev) => ({ ...prev, costDays: p.days }))}
                className={cn(
                  "cursor-pointer rounded border px-2 py-1 transition-colors hover:bg-muted font-mono",
                  retention.costDays === p.days ? "bg-primary text-primary-foreground border-primary" : "bg-background"
                )}
              >
                {p.label}
              </button>
            ))}
          </div>
          <div className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-5">
            {RETENTION_FIELDS.map((f) => {
              const val = retention[f.key] ?? (f.key === "costDays" ? 730 : 90);
              const months = (val / 30.416).toFixed(1);
              const years = (val / 365).toFixed(1);
              return (
                <div key={f.key} className="rounded-lg border p-3 bg-card flex flex-col justify-between">
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{f.label}</p>
                    <div className="mt-2 flex items-center gap-1.5">
                      <Input
                        type="number"
                        min={1}
                        max={3650}
                        value={val}
                        onChange={(e) => setRetention((prev) => ({ ...prev, [f.key]: Math.max(1, Number(e.target.value)) }))}
                        className="h-8 w-24 font-mono font-medium"
                      />
                      <span className="text-xs text-muted-foreground">{f.suffix}</span>
                    </div>
                  </div>
                  <div className="mt-2 pt-2 border-t text-[11px] text-muted-foreground/80 font-mono">
                    ≈ {months} mo {val >= 365 ? `(${years} yr)` : ""}
                  </div>
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-col gap-3 space-y-0 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Mail className="h-4 w-4 text-primary" /> Email delivery (SMTP)
            </CardTitle>
            <CardDescription>
              SMTP transport used by scheduled reports and digest emails. Leave host empty to disable sending.
            </CardDescription>
          </div>
          <Button size="sm" onClick={saveSmtp} disabled={smtpSaving || !smtpLoaded}>
            <Save className="h-3.5 w-3.5" /> {smtpSaving ? "Saving…" : "Save email settings"}
          </Button>
        </CardHeader>
        <CardContent className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="smtp-host">SMTP host</Label>
            <Input id="smtp-host" placeholder="smtp.example.com" value={smtp.smtp_host || ""} onChange={(e) => setSmtp((p) => ({ ...p, smtp_host: e.target.value }))} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="smtp-port">Port</Label>
            <Input id="smtp-port" type="number" placeholder="587" value={smtp.smtp_port || "587"} onChange={(e) => setSmtp((p) => ({ ...p, smtp_port: e.target.value }))} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="smtp-from">From address</Label>
            <Input id="smtp-from" placeholder="reports@example.com" value={smtp.smtp_from || ""} onChange={(e) => setSmtp((p) => ({ ...p, smtp_from: e.target.value }))} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="smtp-user">Username (optional)</Label>
            <Input id="smtp-user" placeholder="api key / login" value={smtp.smtp_user || ""} onChange={(e) => setSmtp((p) => ({ ...p, smtp_user: e.target.value }))} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="smtp-pass">Password (optional)</Label>
            <Input id="smtp-pass" type="password" placeholder="••••••••" value={smtp.smtp_pass || ""} onChange={(e) => setSmtp((p) => ({ ...p, smtp_pass: e.target.value }))} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>FOCUS / CUR ingest</CardTitle>
          <CardDescription>Upload a FOCUS or AWS CUR CSV. Cost dashboards prefer this ledger over computed series.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-2">
          <Input type="file" accept=".csv,text/csv" onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            const text = await file.text();
            const res = await fetch("/api/focus", { method: "POST", body: text });
            const json = await res.json();
            if (json.ok) toast.success(`Ingested ${json.rows} FOCUS rows`);
            else toast.error(json.error || "Ingest failed");
          }} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Invites, MFA, API tokens, backup</CardTitle>
          <CardDescription>Invite teammates by email, enable TOTP, issue Bearer es1. tokens, snapshot ClickHouse tables.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          <InviteMfaBackupPanel />
        </CardContent>
      </Card>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-md max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Cloud className="h-4 w-4 text-primary" /> Add {PROVIDER_LABEL[provider]}
            </DialogTitle>
            <DialogDescription>
              Enter credentials to scrape real infrastructure.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="acc-name">Account name</Label>
              <Input id="acc-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={provider + " production"} />
            </div>

            {(FIELD_DEFS[provider] || []).map((f) => (
              <div key={f.key} className="space-y-1.5">
                <Label htmlFor={"f-" + f.key}>{f.label}</Label>
                <Input
                  id={"f-" + f.key}
                  value={form[f.key] || ""}
                  onChange={(e) => setForm((prev) => ({ ...prev, [f.key]: e.target.value }))}
                  type={f.type || "text"}
                  placeholder={f.placeholder}
                />
              </div>
            ))}
          </div>

          <DialogFooter>
            <Button onClick={saveAccount} disabled={saving || !name}>
              {saving ? "Saving…" : "Connect account"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={userDialogOpen} onOpenChange={setUserDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <UserPlus className="h-4 w-4 text-primary" /> Create Local User
            </DialogTitle>
            <DialogDescription>
              Add a new user and assign their role / group access level.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="u-name">Username</Label>
              <Input
                id="u-name"
                value={userForm.name}
                onChange={(e) => setUserForm((prev) => ({ ...prev, name: e.target.value }))}
                placeholder="e.g. jdoe"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="u-pass">Password</Label>
              <Input
                id="u-pass"
                type="password"
                value={userForm.password}
                onChange={(e) => setUserForm((prev) => ({ ...prev, password: e.target.value }))}
                placeholder="••••••••"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="u-label">Full Name / Label</Label>
              <Input
                id="u-label"
                value={userForm.label}
                onChange={(e) => setUserForm((prev) => ({ ...prev, label: e.target.value }))}
                placeholder="e.g. Jane Doe"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="u-role">Role / Group</Label>
              <select
                id="u-role"
                value={userForm.role}
                onChange={(e) => setUserForm((prev) => ({ ...prev, role: e.target.value }))}
                className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none cursor-pointer"
              >
                {ROLES.map((r) => (
                  <option key={r.value} value={r.value}>{r.label}</option>
                ))}
              </select>
            </div>
          </div>

          <DialogFooter>
            <Button onClick={saveUser} disabled={userSaving || !userForm.name || !userForm.password}>
              {userSaving ? "Creating…" : "Create User"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function InviteMfaBackupPanel() {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("viewer");
  const [inviteUrl, setInviteUrl] = useState("");
  const [mfa, setMfa] = useState<{ enabled?: boolean; otpauthUrl?: string; secret?: string }>({});
  const [code, setCode] = useState("");
  const [tokens, setTokens] = useState<Array<{ id: string; name: string; role: string; revoked: number }>>([]);
  const [tokenName, setTokenName] = useState("ci");
  const [plainToken, setPlainToken] = useState("");
  const [backups, setBackups] = useState<Array<{ id: string; created_at: string }>>([]);

  useEffect(() => {
    fetch("/api/mfa").then((r) => r.json()).then(setMfa).catch(() => {});
    fetch("/api/tokens").then((r) => r.json()).then((j) => setTokens(j.tokens || [])).catch(() => {});
    fetch("/api/backup").then((r) => r.json()).then((j) => setBackups(j.backups || [])).catch(() => {});
  }, []);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap gap-2">
        <Input placeholder="invitee@company.com" value={email} onChange={(e) => setEmail(e.target.value)} className="max-w-xs" />
        <select value={role} onChange={(e) => setRole(e.target.value)} className="rounded-md border bg-background px-2 text-sm">
          {ROLES.map((r) => (
            <option key={r.value} value={r.value}>{r.label}</option>
          ))}
        </select>
        <Button size="sm" onClick={async () => {
          const res = await fetch("/api/invites", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, role }) });
          const json = await res.json();
          if (json.ok) {
            setInviteUrl(json.url);
            toast.success("Invite created");
          } else toast.error(json.error || "Invite failed");
        }}>Send invite</Button>
      </div>
      {inviteUrl ? <p className="break-all text-xs text-muted-foreground">{inviteUrl}</p> : null}

      <div className="space-y-2">
        <p className="font-medium">Authenticator (TOTP) {mfa.enabled ? "— enabled" : "— off"}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={async () => {
            const json = await (await fetch("/api/mfa", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "begin" }) })).json();
            setMfa(json);
          }}>Start setup</Button>
          <Input placeholder="6-digit code" value={code} onChange={(e) => setCode(e.target.value)} className="w-32" />
          <Button size="sm" onClick={async () => {
            const json = await (await fetch("/api/mfa", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "confirm", code }) })).json();
            if (json.ok) toast.success("MFA enabled");
            else toast.error(json.error || "MFA failed");
          }}>Confirm</Button>
          <Button size="sm" variant="ghost" onClick={async () => {
            await fetch("/api/mfa", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "disable" }) });
            toast.success("MFA disabled");
          }}>Disable</Button>
        </div>
        {mfa.otpauthUrl ? <p className="break-all text-xs">{mfa.otpauthUrl}</p> : null}
      </div>

      <div className="space-y-2">
        <p className="font-medium">API tokens (Authorization: Bearer es1.…)</p>
        <div className="flex gap-2">
          <Input value={tokenName} onChange={(e) => setTokenName(e.target.value)} className="w-40" />
          <Button size="sm" onClick={async () => {
            const json = await (await fetch("/api/tokens", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: tokenName, role: "finance" }) })).json();
            if (json.token) {
              setPlainToken(json.token);
              toast.success("Copy this token now — it is shown once");
            }
            const list = await (await fetch("/api/tokens")).json();
            setTokens(list.tokens || []);
          }}>Issue token</Button>
        </div>
        {plainToken ? <p className="break-all font-mono text-xs">{plainToken}</p> : null}
        <ul className="text-xs text-muted-foreground">
          {tokens.map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-2 py-1">
              <span>{t.name} · {t.role} {Number(t.revoked) ? "(revoked)" : ""}</span>
              {!Number(t.revoked) ? (
                <Button size="sm" variant="ghost" onClick={async () => {
                  await fetch("/api/tokens?id=" + t.id, { method: "DELETE" });
                  setTokens((prev) => prev.map((x) => (x.id === t.id ? { ...x, revoked: 1 } : x)));
                }}>Revoke</Button>
              ) : null}
            </li>
          ))}
        </ul>
      </div>

      <div className="space-y-2">
        <p className="font-medium">Backup snapshot</p>
        <Button size="sm" onClick={async () => {
          const json = await (await fetch("/api/backup", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json();
          if (json.ok) toast.success("Snapshot " + json.id);
          else toast.error(json.error || "Backup failed");
          const list = await (await fetch("/api/backup")).json();
          setBackups(list.backups || []);
        }}>Create snapshot</Button>
        <ul className="text-xs text-muted-foreground">
          {backups.map((b) => (
            <li key={b.id} className="flex items-center justify-between py-1">
              <span>{b.id} · {b.created_at}</span>
              <Button size="sm" variant="outline" onClick={async () => {
                const json = await (await fetch("/api/backup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ restoreId: b.id }) })).json();
                if (json.ok) toast.success("Restored " + json.restored + " rows");
                else toast.error(json.error || "Restore failed");
              }}>Restore</Button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

