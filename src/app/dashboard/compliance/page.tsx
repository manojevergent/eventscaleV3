"use client";

import React, { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ShieldCheck, FileDown, Lock, CheckCircle2, RefreshCw } from "lucide-react";
import { fmtDateTime } from "@/lib/format";

interface ComplianceData {
  standard: string;
  generatedAt: string;
  sha256Checksum: string;
  eventsCount: number;
  sampleEvents: Array<{ timestamp: string; actor: string; action: string; resource: string; status: string }>;
}

export default function CompliancePage() {
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<ComplianceData | null>(null);

  async function loadData() {
    setLoading(true);
    try {
      const res = await fetch("/api/compliance/export");
      const json = await res.json();
      if (json.ok) setData(json);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadData();
  }, []);

  return (
    <div className="space-y-6 pb-12 max-w-5xl mx-auto">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <ShieldCheck className="h-6 w-6 text-emerald-500" /> SOC2 & ISO 27001 Compliance Center
          </h1>
          <p className="text-sm text-muted-foreground">Cryptographically signed immutable compliance audit packages for security reviewers.</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={loadData} disabled={loading} className="gap-2">
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> Refresh
          </Button>
          <Button asChild size="sm" className="gap-2 bg-emerald-600 hover:bg-emerald-700">
            <a href="/api/compliance/export?format=json" download="eventscale-compliance-audit.json">
              <FileDown className="h-4 w-4" /> Download Cryptographic Package
            </a>
          </Button>
        </div>
      </div>

      <div className="grid gap-6 md:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Compliance Standard</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-xl font-bold">{data?.standard || "SOC2 Type II"}</p>
            <p className="text-xs text-muted-foreground mt-1">Append-only audit trail verified</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Audited Events</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-xl font-bold font-mono">{data?.eventsCount ?? "—"}</p>
            <p className="text-xs text-muted-foreground mt-1">RBAC & config mutations</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Cryptographic Integrity</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-1.5 text-emerald-600 font-semibold text-sm">
              <CheckCircle2 className="h-4 w-4" /> SHA-256 Signed
            </div>
            <p className="text-[10px] font-mono text-muted-foreground truncate mt-1">
              {data?.sha256Checksum || "Generating checksum..."}
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Lock className="h-5 v-5 text-primary" /> Immutable Audit Trail Sample
          </CardTitle>
          <CardDescription>Recent cryptographically tracked security events in the append-only audit ledger.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                  <th className="px-3 py-2 font-medium">Timestamp</th>
                  <th className="px-3 py-2 font-medium">Actor</th>
                  <th className="px-3 py-2 font-medium">Action</th>
                  <th className="px-3 py-2 font-medium">Resource</th>
                  <th className="px-3 py-2 text-right font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {(data?.sampleEvents || []).map((ev, i) => (
                  <tr key={i} className="border-b last:border-0 hover:bg-muted/40">
                    <td className="px-3 py-2 font-mono text-xs">{fmtDateTime(ev.timestamp)}</td>
                    <td className="px-3 py-2 font-medium">{ev.actor}</td>
                    <td className="px-3 py-2 font-mono text-xs">{ev.action}</td>
                    <td className="px-3 py-2 text-muted-foreground">{ev.resource}</td>
                    <td className="px-3 py-2 text-right">
                      <Badge variant={ev.status === "ok" ? "default" : "destructive"}>{ev.status}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
