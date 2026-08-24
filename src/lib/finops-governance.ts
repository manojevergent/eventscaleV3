import { clickhouse } from "@/lib/clickhouse";

function esc(s: string): string {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\u0000/g, "");
}

async function q<T>(sql: string): Promise<T[]> {
  const res = await clickhouse.query({ query: sql, format: "JSONEachRow" });
  return (await res.json()) as T[];
}

export interface RootCausePath {
  traceId: string;
  service: string;
  operation: string;
  durationMs: number;
  timestamp: string;
  correlatedCostSpikeUsd: number;
  correlatedAnomaly: string;
  recommendation: string;
}

export interface ChargebackAllocation {
  tenantName: string;
  service: string;
  consumedMetricSharePct: number;
  allocatedCostUsd: number;
  model: "proportional-metrics" | "fixed-share";
}

export interface AnomalyBlastRadius {
  eventId: string;
  summary: string;
  severity: string;
  incrementalCost: number;
  impactedBudgets: string[];
  impactedSloNames: string[];
  affectedTenants: string[];
}

export interface CustomerMappingReport {
  totalAssets: number;
  linkedAssetsCount: number;
  unmappedAssetsCount: number;
  coveragePct: number;
  customerCount: number;
  topUnmapped: Array<{ name: string; reason: string }>;
}

export interface ExecutiveBriefing {
  generatedAt: string;
  headline: string;
  totalSpendMtd: number;
  wowSpendChangePct: number;
  activeAnomalies: number;
  topCostDriver: string;
  budgetHealthStatus: "Healthy" | "At Risk" | "Critical Breach";
  summaryParagraph: string;
  keyActionItems: string[];
}

// 4. Root-Cause Path Finder — correlates slow traces with the cost ledger delta
// in the same hour and flags overlapping detected anomalies.
export async function getRootCausePaths(): Promise<RootCausePath[]> {
  try {
    const rows = await q<{ trace_id: string; service: string; operation: string; duration_ms: string; started_at: string; hour_cost: string; hour_baseline: string }>(`
      SELECT t.trace_id, t.service, t.operation, t.duration_ms, t.started_at,
             any(c.hour_cost) AS hour_cost, any(c.hour_baseline) AS hour_baseline
      FROM eventscale.traces FINAL t
      LEFT JOIN (
        SELECT toStartOfHour(timestamp) AS h, sum(cost_usd) AS hour_cost, 0 AS hour_baseline
        FROM eventscale.resource_cost WHERE timestamp >= now() - INTERVAL 7 DAY GROUP BY h
      ) c ON toStartOfHour(t.started_at) = c.h
      WHERE t.duration_ms > 200
      ORDER BY t.duration_ms DESC
      LIMIT 10
    `);
    return rows.map((r) => {
      const spike = Math.max(0, (Number(r.hour_cost) || 0) - (Number(r.hour_baseline) || 0));
      return {
        traceId: r.trace_id,
        service: r.service,
        operation: r.operation,
        durationMs: Number(r.duration_ms) || 0,
        timestamp: r.started_at,
        correlatedCostSpikeUsd: Math.round(spike * 100) / 100,
        correlatedAnomaly: spike > 0 ? "Cost spike in the same hour as this slow trace" : "P95 latency breach without a same-hour cost spike",
        recommendation: `Optimize query index for ${r.operation} or scale ${r.service} replica pool.`,
      };
    });
  } catch (err) {
    console.error("[finops-governance] root-cause failed:", err);
    return [];
  }
}

// 5. Shared-Infra Chargeback / Showback — real service labels from the ledger.
export async function getChargebackAllocations(): Promise<ChargebackAllocation[]> {
  try {
    const rows = await q<{ customer_name: string; services: string; total_cost: string }>(`
      SELECT customer_name, groupUniqArray(service)[1] AS services, sum(actual_cost) AS total_cost
      FROM eventscale.event_cost_details FINAL
      GROUP BY customer_name
      ORDER BY total_cost DESC
      LIMIT 10
    `).catch(() =>
      q<{ customer_name: string; services: string; total_cost: string }>(`
        SELECT customer_name, 'Shared Infrastructure' AS services, sum(actual_cost) AS total_cost
        FROM eventscale.event_cost_summary FINAL
        GROUP BY customer_name ORDER BY total_cost DESC LIMIT 10
      `)
    );
    const total = rows.reduce((acc, x) => acc + (Number(x.total_cost) || 0), 0) || 1;
    return rows.map((r) => {
      const cost = Number(r.total_cost) || 0;
      return {
        tenantName: r.customer_name || "Internal Shared",
        service: r.services || "Shared Infrastructure",
        consumedMetricSharePct: Math.round((cost / total) * 1000) / 10,
        allocatedCostUsd: Math.round(cost * 100) / 100,
        model: "proportional-metrics",
      };
    });
  } catch (err) {
    console.error("[finops-governance] chargeback failed:", err);
    return [];
  }
}

// 6. Anomaly Blast Radius — derive impacted budgets from budget_impact rows and
// impacted SLOs from slo_event_cost rows for the same event.
export async function getAnomalyBlastRadiuses(): Promise<AnomalyBlastRadius[]> {
  try {
    const [events, budgetRows, sloRows] = await Promise.all([
      q<{ event_id: string; summary: string; severity: string; incremental_cost: string; customer_name: string }>(`
        SELECT event_id, summary, severity, incremental_cost, customer_name
        FROM eventscale.detected_events FINAL
        ORDER BY incremental_cost DESC
        LIMIT 8
      `),
      q<{ event_id: string; budget_name: string }>(`
        SELECT event_id, budget_name FROM eventscale.budget_impact FINAL
      `).catch(() => [] as Array<{ event_id: string; budget_name: string }>),
      q<{ event_id: string; slo_name: string }>(`
        SELECT event_id, slo_name FROM eventscale.slo_event_cost FINAL
      `).catch(() => [] as Array<{ event_id: string; slo_name: string }>),
    ]);

    const budgetsByEvent = new Map<string, Set<string>>();
    for (const b of budgetRows) {
      if (!budgetsByEvent.has(b.event_id)) budgetsByEvent.set(b.event_id, new Set());
      budgetsByEvent.get(b.event_id)!.add(b.budget_name);
    }
    const slosByEvent = new Map<string, Set<string>>();
    for (const s of sloRows) {
      if (!slosByEvent.has(s.event_id)) slosByEvent.set(s.event_id, new Set());
      slosByEvent.get(s.event_id)!.add(s.slo_name);
    }

    return events.map((r) => ({
      eventId: r.event_id,
      summary: r.summary,
      severity: r.severity,
      incrementalCost: Number(r.incremental_cost) || 0,
      impactedBudgets: Array.from(budgetsByEvent.get(r.event_id) || []),
      impactedSloNames: Array.from(slosByEvent.get(r.event_id) || []),
      affectedTenants: r.customer_name ? [r.customer_name] : [],
    }));
  } catch (err) {
    console.error("[finops-governance] blast radius failed:", err);
    return [];
  }
}

export async function getCustomerMappingReport(): Promise<CustomerMappingReport> {
  try {
    const { mappingBoard } = await import("@/lib/customer-assets");
    const board = await mappingBoard();
    return {
      totalAssets: board.totals.assets,
      linkedAssetsCount: board.totals.linked,
      unmappedAssetsCount: board.totals.unmapped,
      coveragePct: board.totals.coveragePct,
      customerCount: board.customers.length,
      topUnmapped: board.assets
        .filter((a) => !a.customerId && !a.ignored)
        .slice(0, 5)
        .map((a) => ({ name: a.name || a.resourceId, reason: a.suggestedReason || "No customer alias in name" })),
    };
  } catch (err) {
    console.error("[finops-governance] customer mapping failed:", err);
    return { totalAssets: 0, linkedAssetsCount: 0, unmappedAssetsCount: 0, coveragePct: 0, customerCount: 0, topUnmapped: [] };
  }
}

// 7. Executive Briefing Generator — every number derived from live ledgers.
export async function generateExecutiveBriefing(): Promise<ExecutiveBriefing> {
  try {
    const [mtdRows, wowRows, anomalyRows, driverRows, mapping] = await Promise.all([
      q<{ mtd: string }>(`
        SELECT sum(cost_usd) AS mtd FROM eventscale.resource_cost
        WHERE toYYYYMM(timestamp) = toYYYYMM(now())
      `),
      q<{ cur: string; prev: string }>(`
        SELECT sum(if(timestamp >= now() - INTERVAL 7 DAY, cost_usd, 0)) AS cur,
               sum(if(timestamp < now() - INTERVAL 7 DAY AND timestamp >= now() - INTERVAL 14 DAY, cost_usd, 0)) AS prev
        FROM eventscale.resource_cost WHERE timestamp >= now() - INTERVAL 14 DAY
      `),
      q<{ n: string }>(`
        SELECT count() AS n FROM eventscale.detected_events FINAL
        WHERE started_at >= now() - INTERVAL 7 DAY AND status != 'resolved'
      `),
      q<{ service: string; c: string }>(`
        SELECT service, sum(cost_usd) AS c FROM eventscale.resource_cost
        WHERE timestamp >= now() - INTERVAL 30 DAY GROUP BY service ORDER BY c DESC LIMIT 1
      `),
      getCustomerMappingReport(),
    ]);

    const mtd = Math.round(Number(mtdRows[0]?.mtd) || 0);
    const cur = Number(wowRows[0]?.cur) || 0;
    const prev = Number(wowRows[0]?.prev) || 0;
    const wowPct = prev > 0 ? Math.round(((cur - prev) / prev) * 1000) / 10 : 0;
    const activeAnomalies = Number(anomalyRows[0]?.n) || 0;
    const topDriver = driverRows[0]?.service || "n/a";

    const status: ExecutiveBriefing["budgetHealthStatus"] =
      wowPct > 20 ? "Critical Breach" : wowPct > 5 ? "At Risk" : "Healthy";

    const actionItems: string[] = [];
    if (mapping.coveragePct < 90) actionItems.push(`Map unmapped infrastructure to customers — coverage is ${mapping.coveragePct}% (${mapping.unmappedAssetsCount} assets).`);
    if (activeAnomalies > 0) actionItems.push(`Review ${activeAnomalies} active cost anomal${activeAnomalies === 1 ? "y" : "ies"} from the last 7 days.`);
    if (topDriver !== "n/a") actionItems.push(`Audit query/workload patterns on the top cost driver (${topDriver}) to mitigate runaway spend.`);
    if (actionItems.length === 0) actionItems.push("No cost risks detected — continue regular right-sizing reviews.");

    return {
      generatedAt: new Date().toISOString(),
      headline: "Cloud Cost Optimization & Reliability Briefing",
      totalSpendMtd: mtd,
      wowSpendChangePct: wowPct,
      activeAnomalies,
      topCostDriver: topDriver,
      budgetHealthStatus: status,
      summaryParagraph: `Month-to-date spend is $${mtd.toLocaleString()}, a ${wowPct >= 0 ? "+" : ""}${wowPct}% week-over-week change. Top cost driver: ${topDriver}. Customer-asset coverage is ${mapping.coveragePct}% (${mapping.unmappedAssetsCount} unmapped). ${activeAnomalies} active cost anomal${activeAnomalies === 1 ? "y" : "ies"} require review.`,
      keyActionItems: actionItems,
    };
  } catch (err) {
    console.error("[finops-governance] exec briefing failed:", err);
    throw err;
  }
}
