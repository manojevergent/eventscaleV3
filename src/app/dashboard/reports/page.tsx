"use client";

import { useEffect, useState } from "react";
import { CalendarClock, DatabaseBackup, FileDown, FileText, Loader2, Mail, Play, Plus, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";

interface Schedule {
  id: string;
  name: string;
  cadence: string;
  format: string;
  audience: string;
  recipients: string[];
  section: string;
  period: string;
  enabled: boolean;
  lastRunAt: string | null;
  lastStatus: string;
}

interface OutboxItem {
  id: string;
  scheduleId: string;
  toAddress: string;
  subject: string;
  status: string;
  transport: string;
  error: string;
  createdAt: string;
}

const STATUS_BADGE: Record<string, string> = {
  delivered: "bg-green-100 text-green-700",
  queued: "bg-blue-100 text-blue-700",
  smtp_unavailable: "bg-amber-100 text-amber-700",
  error: "bg-red-100 text-red-700",
};

export default function ReportsPage() {
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [outbox, setOutbox] = useState<OutboxItem[]>([]);
  const [cadenceOptions, setCadenceOptions] = useState<Array<{ label: string; value: string }>>([]);
  const [sectionOptions, setSectionOptions] = useState<Array<{ label: string; value: string }>>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [exportSection, setExportSection] = useState("overview");
  const [exportPeriod, setExportPeriod] = useState("7d");
  const [form, setForm] = useState({
    name: "",
    cadence: "weekly",
    format: "PDF",
    audience: "Finance",
    recipients: "finance@eventscale.local",
    section: "overview",
    period: "7d",
  });

  async function load() {
    const res = await fetch("/api/reports");
    if (!res.ok) return;
    const json = await res.json();
    setSchedules(json.schedules || []);
    setOutbox(json.outbox || []);
    setCadenceOptions(json.cadenceOptions || []);
    setSectionOptions(json.sectionOptions || []);
  }

  useEffect(() => {
    load();
  }, []);

  async function exportPdf() {
    setBusy("pdf");
    setNotice("");
    try {
      const res = await fetch("/api/export/pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ section: exportSection, period: exportPeriod }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setNotice(json.detail || json.error || "PDF export failed.");
        return;
      }
      const blob = await res.blob();
      const disposition = res.headers.get("content-disposition") || "";
      const match = /filename="([^"]+)"/.exec(disposition);
      const filename = match?.[1] || `eventscale-${exportSection}-report-${exportPeriod}.pdf`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      setNotice(`Generated ${filename}`);
    } catch {
      setNotice("PDF export failed.");
    } finally {
      setBusy(null);
    }
  }

  function exportCsv() {
    setBusy("csv");
    setNotice("");
    const a = document.createElement("a");
    a.href = "/api/export/csv?metric=requests&period=7d";
    a.download = "eventscale-metrics-7d.csv";
    a.click();
    setBusy(null);
  }

  async function runBackup() {
    setBusy("backup");
    setNotice("");
    try {
      const res = await fetch("/api/backup", { method: "POST" });
      const json = await res.json();
      setNotice(json.message || (json.ok ? "Backup completed." : "Backup failed."));
    } catch {
      setNotice("Backup failed.");
    } finally {
      setBusy(null);
    }
  }

  async function createSchedule() {
    setBusy("create");
    setNotice("");
    const recipients = form.recipients
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const res = await fetch("/api/reports", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...form, recipients }),
    });
    const json = await res.json();
    if (res.ok && json.ok) {
      setShowForm(false);
      setForm({ ...form, name: "" });
      await load();
    } else {
      setNotice("Failed to create schedule: " + (json.error || "unknown error"));
    }
    setBusy(null);
  }

  async function runSchedule(id: string) {
    setBusy("run:" + id);
    setNotice("");
    const res = await fetch("/api/reports", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    const json = await res.json();
    setNotice(
      json.ok
        ? (json.status === "delivered" ? "Report generated and emailed." : "Report generated (" + (json.detail || json.status) + ").")
        : "Failed to run: " + (json.detail || json.status)
    );
    await load();
    setBusy(null);
  }

  async function deleteSchedule(id: string) {
    setBusy("delete:" + id);
    setNotice("");
    const res = await fetch("/api/reports", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    const json = await res.json();
    if (json.ok) setNotice("Schedule deleted.");
    await load();
    setBusy(null);
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold tracking-tight">Reports</h1>
        <p className="text-sm text-muted-foreground">Export snapshots, scheduled digests and backups</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Exports</CardTitle>
          <CardDescription>Download platform reports as PDF or CSV</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-3">
          <select
            value={exportSection}
            onChange={(e) => setExportSection(e.target.value)}
            className="h-9 rounded-md border bg-background px-2.5 text-xs"
            aria-label="Report section"
          >
            {(sectionOptions.length
              ? sectionOptions
              : [
                  { value: "overview", label: "Cost overview" },
                  { value: "events", label: "Events" },
                  { value: "planned-events", label: "Planned events" },
                  { value: "capacity", label: "Capacity" },
                  { value: "customers", label: "Customers" },
                ]
            ).map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
          <select
            value={exportPeriod}
            onChange={(e) => setExportPeriod(e.target.value)}
            className="h-9 rounded-md border bg-background px-2.5 text-xs"
            aria-label="Report period"
          >
            <option value="1d">Last day</option>
            <option value="7d">Last 7 days</option>
            <option value="30d">Last 30 days</option>
          </select>
          <Button onClick={exportPdf} disabled={busy !== null}>
            {busy === "pdf" ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
            Export PDF
          </Button>
          <Button variant="secondary" onClick={exportCsv} disabled={busy !== null}>
            {busy === "csv" ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileDown className="h-4 w-4" />}
            Export CSV
          </Button>
          <Separator orientation="vertical" className="h-8" />
          <Button variant="outline" onClick={runBackup} disabled={busy !== null}>
            {busy === "backup" ? <Loader2 className="h-4 w-4 animate-spin" /> : <DatabaseBackup className="h-4 w-4" />}
            Run Backup
          </Button>
        </CardContent>
        {notice ? (
          <CardContent className="pt-0">
            <p className="text-sm text-blue-600">{notice}</p>
          </CardContent>
        ) : null}
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2">
              <CalendarClock className="h-4 w-4 text-primary" /> Scheduled reports
            </CardTitle>
            <CardDescription>Automated digests delivered to your team</CardDescription>
          </div>
          <Button size="sm" variant="outline" onClick={() => setShowForm((v) => !v)}>
            <Plus className="h-3.5 w-3.5" /> {showForm ? "Cancel" : "New schedule"}
          </Button>
        </CardHeader>

        {showForm ? (
          <CardContent className="border-t">
            <div className="grid gap-3 sm:grid-cols-2">
              <input
                className="rounded-md border px-3 py-2 text-sm"
                placeholder="Report name"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
              <input
                className="rounded-md border px-3 py-2 text-sm"
                placeholder="Recipients (comma-separated emails)"
                value={form.recipients}
                onChange={(e) => setForm({ ...form, recipients: e.target.value })}
              />
              <select
                className="rounded-md border px-3 py-2 text-sm"
                value={form.cadence}
                onChange={(e) => setForm({ ...form, cadence: e.target.value })}
              >
                {cadenceOptions.map((c) => (
                  <option key={c.value} value={c.value}>{c.label}</option>
                ))}
              </select>
              <select
                className="rounded-md border px-3 py-2 text-sm"
                value={form.format}
                onChange={(e) => setForm({ ...form, format: e.target.value })}
              >
                <option value="PDF">PDF</option>
                <option value="CSV">CSV</option>
              </select>
              <select
                className="rounded-md border px-3 py-2 text-sm"
                value={form.section}
                onChange={(e) => setForm({ ...form, section: e.target.value })}
              >
                {sectionOptions.map((s) => (
                  <option key={s.value} value={s.value}>{s.label}</option>
                ))}
              </select>
              <select
                className="rounded-md border px-3 py-2 text-sm"
                value={form.period}
                onChange={(e) => setForm({ ...form, period: e.target.value })}
              >
                <option value="1d">Last day</option>
                <option value="7d">Last 7 days</option>
                <option value="30d">Last 30 days</option>
              </select>
            </div>
            <div className="mt-3 flex gap-2">
              <Button size="sm" onClick={createSchedule} disabled={busy === "create"}>
                {busy === "create" ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                Create schedule
              </Button>
              <input
                className="rounded-md border px-3 py-2 text-sm"
                placeholder="Audience (e.g. SRE on-call)"
                value={form.audience}
                onChange={(e) => setForm({ ...form, audience: e.target.value })}
              />
            </div>
          </CardContent>
        ) : null}

        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                  <th className="px-4 py-2 font-medium">Report</th>
                  <th className="px-4 py-2 font-medium">Cadence</th>
                  <th className="px-4 py-2 font-medium">Format</th>
                  <th className="px-4 py-2 font-medium">Recipients</th>
                  <th className="px-4 py-2 font-medium">Last run</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                  <th className="px-4 py-2 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {schedules.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-6 text-center text-sm text-muted-foreground">
                      No schedules yet. Create one to start receiving digests.
                    </td>
                  </tr>
                ) : (
                  schedules.map((s) => (
                    <tr key={s.id} className="border-b">
                      <td className="px-4 py-2.5 font-medium">{s.name}</td>
                      <td className="px-4 py-2.5 text-muted-foreground">{s.cadence}</td>
                      <td className="px-4 py-2.5"><Badge variant="secondary">{s.format}</Badge></td>
                      <td className="px-4 py-2.5 text-muted-foreground">{s.recipients.join(", ") || "—"}</td>
                      <td className="px-4 py-2.5 text-muted-foreground">
                        {s.lastRunAt ? s.lastRunAt.slice(0, 16).replace("T", " ") : "never"}
                      </td>
                      <td className="px-4 py-2.5">
                        {s.lastStatus ? (
                          <Badge className={STATUS_BADGE[s.lastStatus] || "bg-gray-100 text-gray-700"}>
                            {s.lastStatus}
                          </Badge>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="flex justify-end gap-1.5">
                          <Button size="sm" variant="ghost" onClick={() => runSchedule(s.id)} disabled={busy !== null}>
                            {busy === "run:" + s.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                            Run
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => deleteSchedule(s.id)} disabled={busy !== null}>
                            {busy === "delete:" + s.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5 text-red-500" />}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Mail className="h-4 w-4 text-primary" /> Email outbox
          </CardTitle>
          <CardDescription>Recent email deliveries generated by scheduled reports</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                  <th className="px-4 py-2 font-medium">To</th>
                  <th className="px-4 py-2 font-medium">Subject</th>
                  <th className="px-4 py-2 font-medium">Transport</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                  <th className="px-4 py-2 text-right font-medium">Sent at</th>
                </tr>
              </thead>
              <tbody>
                {outbox.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-sm text-muted-foreground">
                      No emails queued yet.
                    </td>
                  </tr>
                ) : (
                  outbox.map((o) => (
                    <tr key={o.id} className="border-b">
                      <td className="px-4 py-2.5">{o.toAddress}</td>
                      <td className="px-4 py-2.5 text-muted-foreground">{o.subject}</td>
                      <td className="px-4 py-2.5"><Badge variant="outline">{o.transport}</Badge></td>
                      <td className="px-4 py-2.5">
                        <Badge className={STATUS_BADGE[o.status] || "bg-gray-100 text-gray-700"}>{o.status}</Badge>
                      </td>
                      <td className="px-4 py-2.5 text-right text-muted-foreground">{o.createdAt.slice(0, 16).replace("T", " ")}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <div className="border-t px-4 py-3">
            <Button size="sm" variant="ghost" onClick={load}>
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
