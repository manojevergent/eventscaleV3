"use client";

import { useCallback, useEffect, useState } from "react";
import { Activity, Database, Mail, Plus, RefreshCw, Save, Trash2, Users, UserPlus, Wand2 } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LoadingChart } from "@/components/charts";
import { ProviderIcon } from "@/components/aws-service-icon";
import { fmtDateTime } from "@/lib/format";
import { PROVIDER_LABEL } from "@/lib/use-account";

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
  const [retention, setRetention] = useState<Record<string, number>>({});
  const [retentionSaving, setRetentionSaving] = useState(false);
  const [smtp, setSmtp] = useState<Record<string, string>>({});
  const [smtpSaving, setSmtpSaving] = useState(false);
  const [smtpLoaded, setSmtpLoaded] = useState(false);

  // New Relic traffic sources (multiple accounts supported)
  interface NrAccountRow {
    id: string;
    name: string;
    status: string;
    accountId: string;
    region: string;
    lastSyncAt?: string | null;
  }
  interface NrSubAccountRow {
    accountId: string;
    name: string;
    region: string;
    isLinkedDefault: boolean;
    linkSource: string;
    linkedCustomers: string[];
  }
  const [nrAccounts, setNrAccounts] = useState<NrAccountRow[]>([]);
  const [nrSubAccounts, setNrSubAccounts] = useState<NrSubAccountRow[]>([]);
  const [nrForm, setNrForm] = useState({ name: "", apiKey: "", accountId: "", region: "us" });
  const [nrSaving, setNrSaving] = useState(false);
  const [nrRemoving, setNrRemoving] = useState<string | null>(null);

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

  const loadNr = useCallback(async () => {
    try {
      const j = await (await fetch("/api/newrelic/connection")).json();
      if (Array.isArray(j.accounts)) {
        setNrAccounts(j.accounts);
      } else if (j.connected) {
        setNrAccounts([{ id: "legacy", name: j.name || "New Relic", status: "connected", accountId: j.config?.accountId || "", region: j.config?.region || "us", lastSyncAt: j.lastSyncAt }]);
      } else {
        setNrAccounts([]);
      }
      setNrSubAccounts(Array.isArray(j.subAccounts) ? j.subAccounts : []);
    } catch {
      setNrAccounts([]);
      setNrSubAccounts([]);
    }
  }, []);

  useEffect(() => {
    load();
    loadUsers();
    loadNr();
  }, [load, loadUsers, loadNr]);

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
      toast.success("New Relic account added", { description: `Account ${nrForm.accountId} (${nrForm.region}) is now linked.` });
      setNrForm({ name: "", apiKey: "", accountId: "", region: nrForm.region });
      if (Array.isArray(json.accounts)) setNrAccounts(json.accounts);
      else await loadNr();
    } catch (e: unknown) {
      toast.error("Failed to link New Relic", { description: e instanceof Error ? e.message : "Unknown error" });
    } finally {
      setNrSaving(false);
    }
  }

  async function disconnectNr(id: string, accountLabel: string) {
    if (!confirm(`Unlink New Relic account "${accountLabel}"? Live traffic queries will stop using this account.`)) return;
    setNrRemoving(id);
    try {
      const res = await fetch(`/api/newrelic/connection?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.ok === false) throw new Error(json.error || "Unlink failed");
      toast.success("New Relic account unlinked");
      if (Array.isArray(json.accounts)) setNrAccounts(json.accounts);
      else await loadNr();
    } catch (e: unknown) {
      toast.error("Unlink failed", { description: e instanceof Error ? e.message : "Unknown error" });
    } finally {
      setNrRemoving(null);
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
      toast.success("Scan complete", { description: `${json.summary?.assets ?? 0} assets discovered` });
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
                      <td className="px-3 py-2">
                        <Badge variant="secondary" className="gap-1">
                          <ProviderIcon provider={a.provider} size={13} />
                          {PROVIDER_LABEL[a.provider] || a.provider}
                        </Badge>
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">{a.config?.demo ? "Demo" : "Live"}</td>
                      <td className="px-3 py-2">
                        <Badge variant={a.status === "error" ? "destructive" : a.status === "connected" ? "default" : "secondary"}>{a.status}</Badge>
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
                <ProviderIcon provider={p} size={15} /> Add {PROVIDER_LABEL[p]}
              </Button>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-col gap-3 space-y-0 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-violet-600" /> New Relic - traffic sources
            </CardTitle>
            <CardDescription>
              New Relic is not a cloud account. Link one or more New Relic accounts here; live traffic
              queries and event correlation combine all linked accounts.
            </CardDescription>
          </div>
          <Badge variant={nrAccounts.length ? "default" : "outline"}>
            {nrAccounts.length ? `${nrAccounts.length} linked` : "Not linked"}
          </Badge>
        </CardHeader>
        <CardContent className="space-y-4">
          {nrAccounts.length > 0 ? (
            <div className="space-y-2">
              {nrAccounts.map((acc) => (
                <div key={acc.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-violet-500/30 bg-violet-500/5 p-3 text-sm">
                  <div>
                    <p className="font-medium">{acc.name || "New Relic"}</p>
                    <p className="text-xs text-muted-foreground">
                      Account {acc.accountId || "-"} · region {acc.region || "us"}
                      {acc.status ? ` · ${acc.status}` : ""}
                      {acc.lastSyncAt ? ` · last sync ${fmtDateTime(acc.lastSyncAt)}` : ""}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="destructive"
                    onClick={() => disconnectNr(acc.id, acc.name || acc.accountId || "New Relic")}
                    disabled={nrRemoving === acc.id}
                  >
                    <Trash2 className="h-3.5 w-3.5" /> {nrRemoving === acc.id ? "Removing…" : "Remove"}
                  </Button>
                </div>
              ))}
            </div>
          ) : null}

          {nrSubAccounts.length > 0 ? (
            <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold">Discovered New Relic sub-accounts</p>
                <span className="text-[10px] text-muted-foreground">
                  via linked API key · customers routed automatically by name/alias
                </span>
              </div>
              <div className="space-y-1">
                {nrSubAccounts.map((sub) => (
                  <div
                    key={`${sub.region}-${sub.accountId}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-background/70 px-2.5 py-1.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{sub.name}</span>
                      <span className="font-mono text-[10px] text-muted-foreground">
                        {sub.accountId} · {sub.region}
                      </span>
                      {sub.isLinkedDefault ? (
                        <Badge variant="outline" className="px-1 py-0 text-[9px]">linked default</Badge>
                      ) : null}
                    </div>
                    <span className="text-[10px] text-muted-foreground">
                      {sub.linkSource === "explicit"
                        ? `Explicit link: ${sub.linkedCustomers.join(", ")}`
                        : sub.linkSource === "name-match"
                          ? `Auto-linked: ${sub.linkedCustomers.join(", ")}`
                          : sub.linkSource === "default"
                            ? "Default for customers without a dedicated account"
                            : "No customer match"}
                    </span>
                  </div>
                ))}
              </div>
              <p className="text-[10px] text-muted-foreground">
                Sub-accounts are discovered from the linked New Relic API key; only the default account needs to be added above.
                Customer names/aliases link to matching sub-account names (EPL → EPL, DAZN → DAZN); override with the{" "}
                <code className="rounded bg-muted px-1 font-mono">nrql_customer_accounts</code> app config if needed.
              </p>
            </div>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-4">
            <div className="space-y-1.5">
              <Label htmlFor="nr-name">Display name (optional)</Label>
              <Input id="nr-name" placeholder="New Relic US prod" value={nrForm.name} onChange={(e) => setNrForm((p) => ({ ...p, name: e.target.value }))} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="nr-key">API key (User / INGEST-type)</Label>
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
            <div className="sm:col-span-4">
              <Button size="sm" onClick={saveNr} disabled={nrSaving || !nrForm.apiKey || !nrForm.accountId}>
                <Plus className="h-3.5 w-3.5" /> {nrSaving ? "Adding…" : "Add New Relic account"}
              </Button>
            </div>
          </div>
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
        <CardContent className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-5">
          {RETENTION_FIELDS.map((f) => (
            <div key={f.key} className="rounded-lg border p-3">
              <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{f.label}</p>
              <div className="mt-1 flex items-center gap-1.5">
                <Input
                  type="number"
                  min={1}
                  max={3650}
                  value={retention[f.key] ?? 90}
                  onChange={(e) => setRetention((prev) => ({ ...prev, [f.key]: Number(e.target.value) }))}
                  className="h-8 w-20"
                />
                <span className="text-xs text-muted-foreground">{f.suffix}</span>
              </div>
            </div>
          ))}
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
              <ProviderIcon provider={provider} size={20} /> Add {PROVIDER_LABEL[provider]}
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

