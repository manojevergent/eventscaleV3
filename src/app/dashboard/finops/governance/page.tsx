"use client";

import React, { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ShieldAlert, FileText, GitBranch, PieChart, Tag, RefreshCw, CheckCircle2, AlertOctagon } from "lucide-react";
import { fmtCurrency, fmtCurrencyCompact } from "@/lib/format";
import { AwsServiceIcon } from "@/components/aws-service-icon";

interface RootCausePath {
  traceId: string;
  service: string;
  operation: string;
  durationMs: number;
  timestamp: string;
  correlatedCostSpikeUsd: number;
  correlatedAnomaly: string;
  recommendation: string;
}

interface ChargebackAllocation {
  tenantName: string;
  service: string;
  consumedMetricSharePct: number;
  allocatedCostUsd: number;
  model: string;
}

interface AnomalyBlastRadius {
  eventId: string;
  summary: string;
  severity: string;
  incrementalCost: number;
  impactedBudgets: string[];
  impactedSloNames: string[];
  affectedTenants: string[];
}

interface CustomerMappingReport {
  totalAssets: number;
  linkedAssetsCount: number;
  unmappedAssetsCount: number;
  coveragePct: number;
  customerCount: number;
  topUnmapped: Array<{ name: string; reason: string }>;
}

interface ExecutiveBriefing {
  generatedAt: string;
  headline: string;
  totalSpendMtd: number;
  wowSpendChangePct: number;
  activeAnomalies: number;
  topCostDriver: string;
  budgetHealthStatus: string;
  summaryParagraph: string;
  keyActionItems: string[];
}

export default function FinOpsGovernancePage() {
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<{
    rootCausePaths: RootCausePath[];
    chargeback: ChargebackAllocation[];
    blastRadius: AnomalyBlastRadius[];
    customerMapping: CustomerMappingReport | null;
    briefing: ExecutiveBriefing | null;
  } | null>(null);

  async function loadData() {
    setLoading(true);
    try {
      const res = await fetch("/api/finops/governance");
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
    <div className="space-y-6 pb-12">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Enterprise Governance & Reporting</h1>
          <p className="text-sm text-muted-foreground">Executive briefings, tag compliance, chargeback showback, blast radius, and root-cause correlation.</p>
        </div>
        <Button variant="outline" size="sm" onClick={loadData} disabled={loading} className="gap-2">
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> Refresh
        </Button>
      </div>

      {/* Executive Briefing Card */}
      <Card className="border-primary/50 bg-primary/5">
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle className="flex items-center gap-2 text-lg">
              <FileText className="h-5 w-5 text-primary" /> {data?.briefing?.headline || "Executive Briefing"}
            </CardTitle>
            <Badge variant="secondary">{data?.briefing?.budgetHealthStatus || "Evaluating"}</Badge>
          </div>
          <CardDescription>Automated board-ready synthesized cloud health report</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          <p className="leading-relaxed">{data?.briefing?.summaryParagraph}</p>
          <div className="rounded-lg border bg-card p-3 space-y-2">
            <span className="font-semibold text-xs uppercase tracking-wider text-muted-foreground">Key Recommended Action Items:</span>
            <ul className="list-disc pl-5 space-y-1 text-xs text-muted-foreground">
              {(data?.briefing?.keyActionItems || []).map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-6 md:grid-cols-2">
        {/* Tag Hygiene Scorecard */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Tag className="h-5 w-5 text-emerald-500" /> Assets mapping coverage
            </CardTitle>
            <CardDescription>Infrastructure linked to customers by alias (prod-web-netflix → Netflix) or manual assignment.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between rounded-lg border p-3">
              <div>
                <p className="text-sm font-medium">Mapped assets</p>
                <p className="text-2xl font-bold text-emerald-600">{data?.customerMapping?.coveragePct || 0}%</p>
              </div>
              <div className="text-right text-xs text-muted-foreground">
                <p>{data?.customerMapping?.linkedAssetsCount || 0} linked</p>
                <p className="text-red-500">{data?.customerMapping?.unmappedAssetsCount || 0} unmapped</p>
              </div>
            </div>
            <div className="space-y-2">
              <span className="text-xs font-semibold text-muted-foreground">Unmapped examples</span>
              {(data?.customerMapping?.topUnmapped || []).map((m, i) => (
                <div key={i} className="flex justify-between gap-2 text-xs rounded border px-3 py-1.5">
                  <span className="truncate font-mono">{m.name}</span>
                  <span className="shrink-0 text-muted-foreground">{m.reason}</span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        {/* Shared-Infra Chargeback / Showback */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <PieChart className="h-5 w-5 text-violet-500" /> Shared-Infra Chargeback (Showback)
            </CardTitle>
            <CardDescription>Proportional allocation of shared infrastructure cost to customers.</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {(data?.chargeback || []).map((c, i) => (
                <div key={i} className="flex items-center justify-between text-sm border-b pb-2 last:border-0">
                  <div>
                    <p className="font-medium">{c.tenantName}</p>
                    <p className="flex items-center gap-1 text-xs text-muted-foreground">
                      <AwsServiceIcon service={c.service} size={14} />
                      <span>{c.service} ({c.consumedMetricSharePct}% consumption)</span>
                    </p>
                  </div>
                  <span className="font-mono font-semibold">{fmtCurrency(c.allocatedCostUsd)}</span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Root-Cause Path Finder */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <GitBranch className="h-5 w-5 text-blue-500" /> Root-Cause Path Finder
          </CardTitle>
          <CardDescription>Correlating APM trace latency spikes and ClickHouse query cost explosions.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-3">
            {(data?.rootCausePaths || []).map((p, i) => (
              <div key={i} className="flex items-start justify-between rounded-lg border p-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-semibold">{p.traceId.slice(0, 10)}...</span>
                    <Badge variant="outline" className="gap-1">
                      <AwsServiceIcon service={p.service} size={13} />
                      {p.service}
                    </Badge>
                    <span className="text-xs text-muted-foreground">{p.operation} ({p.durationMs}ms)</span>
                  </div>
                  <p className="text-xs text-amber-600 font-medium">⚠️ {p.correlatedAnomaly}</p>
                  <p className="text-xs text-muted-foreground">💡 {p.recommendation}</p>
                </div>
                <div className="text-right">
                  <span className="font-mono text-xs text-red-500">+{fmtCurrency(p.correlatedCostSpikeUsd)}</span>
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Anomaly Blast Radius */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ShieldAlert className="h-5 w-5 text-red-500" /> Anomaly Blast Radius & Impact
          </CardTitle>
          <CardDescription>Tracing which budgets, SLAs, and downstream teams are impacted by detected cost anomalies.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-4">
            {(data?.blastRadius || []).map((b, i) => (
              <div key={i} className="rounded-lg border p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-sm">{b.summary}</span>
                  <Badge variant={b.severity === "critical" ? "destructive" : "secondary"}>{b.severity}</Badge>
                </div>
                <div className="grid gap-2 md:grid-cols-3 text-xs">
                  <div>
                    <span className="text-muted-foreground font-medium">Incremental Cost:</span>
                    <p className="font-mono font-bold text-red-500">{fmtCurrency(b.incrementalCost)}</p>
                  </div>
                  <div>
                    <span className="text-muted-foreground font-medium">Impacted Budgets:</span>
                    <p>{b.impactedBudgets.join(", ")}</p>
                  </div>
                  <div>
                    <span className="text-muted-foreground font-medium">Impacted SLOs:</span>
                    <p>{b.impactedSloNames.join(", ")}</p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
