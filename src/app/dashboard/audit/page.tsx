"use client";

import { useEffect, useState } from "react";
import { ShieldCheck, ShieldX } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { LoadingChart } from "@/components/charts";
import { fmtDateTime } from "@/lib/format";

interface AuditEntry {
  timestamp: string;
  actor: string;
  role: string;
  action: string;
  resource: string;
  detail: string;
  ip: string;
  status: string;
}

const ROLE_BADGE: Record<string, { label: string; cls: "default" | "secondary" | "destructive" | "outline" }> = {
  admin: { label: "admin", cls: "default" },
  finance: { label: "finance", cls: "secondary" },
  capacity_planner: { label: "planner", cls: "outline" },
};

export default function AuditPage() {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/audit")
      .then((r) => r.json())
      .then((json) => !cancelled && setEntries(json.entries || []))
      .catch(() => setEntries([]));
    return () => {
      cancelled = true;
    };
  }, []);

  if (!entries) {
    return (
      <div className="space-y-6">
        <h1 className="text-xl font-bold tracking-tight">Audit Log</h1>
        <Card>
          <CardContent>
            <LoadingChart height={300} label="Loading audit trail…" />
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold tracking-tight">Audit Log</h1>
        <p className="text-sm text-muted-foreground">
          Every restricted action and RBAC denial is recorded. Admin only.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-primary" /> Access trail
          </CardTitle>
          <CardDescription>{entries.length} recorded entries</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                  <th className="px-4 py-2 font-medium">When</th>
                  <th className="px-4 py-2 font-medium">Actor</th>
                  <th className="px-4 py-2 font-medium">Role</th>
                  <th className="px-4 py-2 font-medium">Action</th>
                  <th className="px-4 py-2 font-medium">Resource</th>
                  <th className="px-4 py-2 font-medium">Detail</th>
                  <th className="px-4 py-2 text-right font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((e, i) => (
                  <tr key={i} className="border-b hover:bg-muted/40">
                    <td className="whitespace-nowrap px-4 py-2 text-muted-foreground">{fmtDateTime(e.timestamp)}</td>
                    <td className="px-4 py-2 font-medium">{e.actor || "—"}</td>
                    <td className="px-4 py-2">
                      <Badge variant={ROLE_BADGE[e.role]?.cls}>{ROLE_BADGE[e.role]?.label || e.role || "—"}</Badge>
                    </td>
                    <td className="px-4 py-2 font-mono text-xs">{e.action}</td>
                    <td className="px-4 py-2 font-mono text-xs text-muted-foreground">{e.resource || "—"}</td>
                    <td className="max-w-[260px] truncate px-4 py-2 text-muted-foreground">{e.detail || "—"}</td>
                    <td className="px-4 py-2 text-right">
                      {e.status === "denied" ? (
                        <Badge variant="destructive" className="gap-1">
                          <ShieldX className="h-3 w-3" /> denied
                        </Badge>
                      ) : (
                        <Badge variant="secondary" className="gap-1">
                          <ShieldCheck className="h-3 w-3" /> ok
                        </Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {entries.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">No audit entries yet.</p> : null}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
