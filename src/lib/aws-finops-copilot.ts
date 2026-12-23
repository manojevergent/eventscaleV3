// AWS AI FinOps Copilot.
//
// Combines the live EventScale FinOps ledgers (AWS Cost Explorer hourly
// resource_cost, detected anomalies, budgets and FOCUS/CUR when present) with
// Amazon Bedrock's Converse API using the connected AWS account credentials.
// If Bedrock model access is unavailable it falls back to a deterministic
// local FinOps analysis over the same live data, so answers never invent spend.

import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import { clickhouse } from "@/lib/clickhouse";
import { listAccounts } from "@/lib/accounts";
import { listDetectedAnomalies, type DetectedAnomaly } from "@/lib/anomaly";
import { listBudgets, type Budget } from "@/lib/budgets";
import { listAssetsCost } from "@/lib/assets-cost";
import { focusHasData } from "@/lib/focus";

const DEFAULT_MODEL_ID = "us.anthropic.claude-sonnet-4-6";

const SYSTEM_PROMPT = `You are AWS AI FinOps Copilot for EventScale.
Answer the user's question using ONLY the live FinOps context supplied below.
Rules:
- Never invent numbers, accounts, services, regions, budgets or anomalies.
- If the context has no relevant data, say so clearly and explain what data is missing.
- Prefer concise, actionable answers with short bullet points.
- Cite the exact service names, regions, customers, assets, budgets and anomalies from the context.
- When explaining a cost change, quantify the change and name the biggest contributors.
- Finish with 1-3 concrete next steps.`;

export interface CopilotCitation {
  source: string;
  detail: string;
}

export interface CopilotStatus {
  configured: boolean;
  provider: "aws-bedrock" | "local-finops-engine";
  model: string;
  region: string;
  awsAccount: string | null;
  awsAccountCount: number;
  hasAwsCredentials: boolean;
}

export interface CopilotAnswer {
  answer: string;
  citations: CopilotCitation[];
  engine: "amazon-bedrock" | "local-finops-engine";
  model: string | null;
  region: string;
  configured: boolean;
  note?: string;
}

interface AwsConnection {
  accountName: string | null;
  accountCount: number;
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  region: string;
  hasCredentials: boolean;
}

interface ServiceCostRow {
  service: string;
  last7d: string;
  prev7d: string;
  last30d: string;
}

interface RegionCostRow {
  region: string;
  cost: string;
}

interface DailyCostRow {
  day: string;
  cost: string;
}

interface CostTotalsRow {
  last7d: string;
  prev7d: string;
  last30d: string;
}

interface FocusCostRow {
  service_name: string;
  cost: string;
}

interface IdleAssetRow {
  name: string;
  service: string;
  region: string;
  cost30d: number;
  utilization: number;
  wasted30d: number;
}

interface FinOpsContext {
  accountNames: string[];
  totals: { last7d: number; prev7d: number; last30d: number; weekChangePct: number };
  services: Array<{ service: string; last7d: number; prev7d: number; last30d: number; weekChangePct: number }>;
  regions: Array<{ region: string; cost: number }>;
  daily: Array<{ day: string; cost: number }>;
  anomalies: DetectedAnomaly[];
  budgets: Budget[];
  focus: Array<{ service: string; cost: number }>;
  idleAssets: IdleAssetRow[];
  hasCostData: boolean;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function pctChange(current: number, previous: number): number {
  if (!previous) return current > 0 ? 100 : 0;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

function money(n: number): string {
  return "$" + round2(n).toLocaleString("en-US", { maximumFractionDigits: 2 });
}

export function getBedrockModelId(): string {
  return process.env.BEDROCK_MODEL_ID || process.env.AWS_BEDROCK_MODEL_ID || DEFAULT_MODEL_ID;
}

function getBedrockRegion(): string {
  return process.env.BEDROCK_REGION || process.env.AWS_BEDROCK_REGION || process.env.AWS_REGION || "us-east-1";
}

async function resolveAwsConnection(): Promise<AwsConnection> {
  let accounts: Array<{ provider: string; name: string; enabled: boolean; config: Record<string, unknown> }> = [];
  try {
    accounts = (await listAccounts(true)).map((a) => ({
      provider: a.provider,
      name: a.name,
      enabled: a.enabled,
      config: a.config || {},
    }));
  } catch (err) {
    console.error("[aws-copilot] account lookup failed:", err);
  }
  const awsAccounts = accounts.filter((a) => a.provider === "aws");
  const enabledAccounts = awsAccounts.filter((a) => a.enabled);
  const account = enabledAccounts[0] || awsAccounts[0];
  const cfg = account?.config || {};
  const accessKeyId = typeof cfg.accessKeyId === "string" ? cfg.accessKeyId : undefined;
  const secretAccessKey = typeof cfg.secretAccessKey === "string" ? cfg.secretAccessKey : undefined;
  const sessionToken = typeof cfg.sessionToken === "string" ? cfg.sessionToken : undefined;
  const hasEnvCreds = Boolean(process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY);
  return {
    accountName: account?.name || null,
    accountCount: enabledAccounts.length,
    accessKeyId,
    secretAccessKey,
    sessionToken,
    region: getBedrockRegion(),
    hasCredentials: Boolean((accessKeyId && secretAccessKey) || hasEnvCreds),
  };
}

export async function getAwsCopilotStatus(): Promise<CopilotStatus> {
  const conn = await resolveAwsConnection();
  return {
    configured: conn.hasCredentials,
    provider: conn.hasCredentials ? "aws-bedrock" : "local-finops-engine",
    model: getBedrockModelId(),
    region: conn.region,
    awsAccount: conn.accountName,
    awsAccountCount: conn.accountCount,
    hasAwsCredentials: conn.hasCredentials,
  };
}

async function queryRows<T>(sql: string): Promise<T[]> {
  try {
    const res = await clickhouse.query({ query: sql, format: "JSONEachRow" });
    return (await res.json()) as T[];
  } catch (err) {
    console.error("[aws-copilot] query failed:", err);
    return [];
  }
}

async function buildFinOpsContext(prompt: string, conn: AwsConnection): Promise<{ data: FinOpsContext; citations: CopilotCitation[] }> {
  const citations: CopilotCitation[] = [];
  const needsWaste = /waste|idle|rightsiz|right-size|unused|utiliz|optimi[sz]|underutil/i.test(prompt);

  const [totalsRows, serviceRows, regionRows, dailyRows, anomalies, budgets, focusAvailable, assetsData] = await Promise.all([
    queryRows<CostTotalsRow>(`
      SELECT
        sumIf(cost_usd, timestamp >= now() - INTERVAL 7 DAY) AS last7d,
        sumIf(cost_usd, timestamp >= now() - INTERVAL 14 DAY AND timestamp < now() - INTERVAL 7 DAY) AS prev7d,
        sum(cost_usd) AS last30d
      FROM eventscale.resource_cost
      WHERE timestamp >= now() - INTERVAL 30 DAY
    `),
    queryRows<ServiceCostRow>(`
      SELECT service,
        sumIf(cost_usd, timestamp >= now() - INTERVAL 7 DAY) AS last7d,
        sumIf(cost_usd, timestamp >= now() - INTERVAL 14 DAY AND timestamp < now() - INTERVAL 7 DAY) AS prev7d,
        sumIf(cost_usd, timestamp >= now() - INTERVAL 30 DAY) AS last30d
      FROM eventscale.resource_cost
      WHERE timestamp >= now() - INTERVAL 30 DAY
      GROUP BY service
      ORDER BY last30d DESC
      LIMIT 12
    `),
    queryRows<RegionCostRow>(`
      SELECT region, sum(cost_usd) AS cost
      FROM eventscale.resource_cost
      WHERE timestamp >= now() - INTERVAL 30 DAY
      GROUP BY region
      ORDER BY cost DESC
      LIMIT 8
    `),
    queryRows<DailyCostRow>(`
      SELECT toDate(timestamp) AS day, sum(cost_usd) AS cost
      FROM eventscale.resource_cost
      WHERE timestamp >= now() - INTERVAL 14 DAY
      GROUP BY day
      ORDER BY day
    `),
    listDetectedAnomalies().catch((err) => {
      console.error("[aws-copilot] anomalies failed:", err);
      return [] as DetectedAnomaly[];
    }),
    listBudgets().catch((err) => {
      console.error("[aws-copilot] budgets failed:", err);
      return [] as Budget[];
    }),
    focusHasData().catch(() => false),
    needsWaste
      ? listAssetsCost().catch((err) => {
          console.error("[aws-copilot] assets-cost failed:", err);
          return null;
        })
      : Promise.resolve(null),
  ]);

  const totalsRow = totalsRows[0];
  const last7d = round2(Number(totalsRow?.last7d) || 0);
  const prev7d = round2(Number(totalsRow?.prev7d) || 0);
  const last30d = round2(Number(totalsRow?.last30d) || 0);

  const services = serviceRows.map((r) => {
    const cur = round2(Number(r.last7d) || 0);
    const prev = round2(Number(r.prev7d) || 0);
    return {
      service: r.service || "Unknown service",
      last7d: cur,
      prev7d: prev,
      last30d: round2(Number(r.last30d) || 0),
      weekChangePct: pctChange(cur, prev),
    };
  });
  const regions = regionRows.map((r) => ({ region: r.region || "global", cost: round2(Number(r.cost) || 0) }));
  const daily = dailyRows.map((r) => ({ day: r.day, cost: round2(Number(r.cost) || 0) }));

  let focus: FocusCostRow[] = [];
  if (focusAvailable) {
    focus = await queryRows<FocusCostRow>(`
      SELECT service_name, sum(effective_cost) AS cost
      FROM eventscale.focus_line_items
      WHERE charge_period_start >= now() - INTERVAL 30 DAY
      GROUP BY service_name
      ORDER BY cost DESC
      LIMIT 6
    `);
  }

  const idleAssets: IdleAssetRow[] = [];
  if (assetsData?.assets?.length) {
    const candidates = assetsData.assets
      .filter((a) => (a.cost30d || 0) > 20 && (a.utilization || 0) < 45)
      .sort((a, b) => (b.cost30d || 0) - (a.cost30d || 0))
      .slice(0, 8);
    for (const a of candidates) {
      idleAssets.push({
        name: a.name,
        service: a.service,
        region: a.region,
        cost30d: round2(a.cost30d || 0),
        utilization: round2(a.utilization || 0),
        wasted30d: round2((a.cost30d || 0) * (1 - (a.utilization || 0) / 100)),
      });
    }
  }

  if (last30d > 0 || services.length) {
    citations.push({ source: "resource_cost", detail: "AWS Cost Explorer hourly cost ledger — last 30 days, 7-day comparison, services, regions and daily trend" });
  }
  if (anomalies.length) citations.push({ source: "detected_events", detail: `${anomalies.length} detected anomaly event(s)` });
  if (budgets.length) citations.push({ source: "budgets", detail: `${budgets.length} configured budget(s) with MTD spend and forecast` });
  if (focus.length) citations.push({ source: "focus_line_items", detail: "FOCUS/CUR billed cost — last 30 days" });
  if (idleAssets.length) citations.push({ source: "assets_cost", detail: "Infrastructure assets with 30-day cost and utilization below 45%" });

  return {
    citations,
    data: {
      accountNames: conn.accountName ? [conn.accountName] : [],
      totals: { last7d, prev7d, last30d, weekChangePct: pctChange(last7d, prev7d) },
      services,
      regions,
      daily,
      anomalies,
      budgets,
      focus: focus.map((r) => ({ service: r.service_name || "Unknown service", cost: round2(Number(r.cost) || 0) })),
      idleAssets,
      hasCostData: last30d > 0 || services.length > 0 || focus.length > 0,
    },
  };
}

function formatContext(ctx: FinOpsContext): string {
  const lines: string[] = [];
  lines.push(`Connected AWS accounts: ${ctx.accountNames.length ? ctx.accountNames.join(", ") : "none identified"}.`);
  lines.push(
    `Cost ledger (resource_cost, last 30 days, USD): total ${money(ctx.totals.last30d)}; last 7 days ${money(ctx.totals.last7d)}; prior 7 days ${money(ctx.totals.prev7d)}; week-over-week change ${ctx.totals.weekChangePct >= 0 ? "+" : ""}${ctx.totals.weekChangePct}%.`
  );

  lines.push("Top services by 30-day spend:");
  for (const s of ctx.services.slice(0, 10)) {
    lines.push(
      `- ${s.service}: 30d ${money(s.last30d)}, last 7d ${money(s.last7d)}, prior 7d ${money(s.prev7d)}, WoW ${s.weekChangePct >= 0 ? "+" : ""}${s.weekChangePct}%`
    );
  }
  if (!ctx.services.length) lines.push("- No resource_cost rows found.");

  lines.push("Top regions by 30-day spend:");
  for (const r of ctx.regions) lines.push(`- ${r.region}: ${money(r.cost)}`);
  if (!ctx.regions.length) lines.push("- No region cost rows found.");

  lines.push("Daily cost trend (last 14 days):");
  for (const d of ctx.daily) lines.push(`- ${d.day}: ${money(d.cost)}`);
  if (!ctx.daily.length) lines.push("- No daily rows found.");

  lines.push("Detected cost/traffic anomalies (top by incremental cost):");
  for (const a of ctx.anomalies.slice(0, 8)) {
    lines.push(
      `- ${a.customer} ${a.type} in ${a.region} (${a.asset || a.services.join(", ") || "shared-infra"}), severity ${a.severity}, incremental ${money(a.incrementalCost)}, delta ${a.deltaPct >= 0 ? "+" : ""}${a.deltaPct}%, confidence ${a.confidence}%, started ${a.startedAt}. ${a.summary}`
    );
  }
  if (!ctx.anomalies.length) lines.push("- No detected anomalies.");

  lines.push("Budgets:");
  const budgetsSorted = [...ctx.budgets].sort((a, b) => b.spendPct - a.spendPct).slice(0, 8);
  for (const b of budgetsSorted) {
    lines.push(
      `- ${b.name} (${b.scope}/${b.team}): limit ${money(b.amount)}, MTD ${money(b.mtdSpend)} (${b.spendPct}%), forecast ${money(b.forecast)} (${b.forecastPct}%), status ${b.status}`
    );
  }
  if (!budgetsSorted.length) lines.push("- No budgets configured.");

  if (ctx.focus.length) {
    lines.push("FOCUS/CUR billed cost last 30 days (top services):");
    for (const f of ctx.focus) lines.push(`- ${f.service}: ${money(f.cost)}`);
  }

  if (ctx.idleAssets.length) {
    lines.push("Idle / underutilized assets (<45% utilization, cost > $20/30d):");
    for (const a of ctx.idleAssets) {
      lines.push(
        `- ${a.name} (${a.service}, ${a.region}): 30d cost ${money(a.cost30d)}, utilization ${a.utilization}%, estimated idle portion ${money(a.wasted30d)}`
      );
    }
  }

  return lines.join("\n");
}

function localAnswer(prompt: string, ctx: FinOpsContext): string {
  const lower = prompt.toLowerCase();
  if (!ctx.hasCostData) {
    return [
      "I could not find any live cost rows in ClickHouse for the last 30 days.",
      "Connect an AWS account under Settings, run a scan/ingest, and make sure the hourly cost ledger is synced. I will not invent spend figures.",
    ].join("\n");
  }

  const out: string[] = [];
  if (/anomal|spike|incident|unusual|risk/.test(lower)) {
    if (!ctx.anomalies.length) {
      out.push("No detected anomalies are currently stored in detected_events.");
    } else {
      const total = ctx.anomalies.reduce((s, a) => s + a.incrementalCost, 0);
      out.push(`Detected ${ctx.anomalies.length} anomaly event(s) with ${money(total)} total incremental cost. Top events:`);
      for (const a of ctx.anomalies.slice(0, 5)) {
        out.push(
          `• ${a.customer} — ${a.type} in ${a.region}: ${money(a.incrementalCost)} incremental (${a.severity} severity, +${a.deltaPct}% vs baseline). ${a.asset || a.services.join(", ")}`
        );
      }
    }
    out.push("Next: open Event Cost or Correlation to drill into the largest event, then check whether the driver was traffic growth or idle capacity.");
    return out.join("\n");
  }

  if (/budget|forecast|overspend|over budget|at risk/.test(lower)) {
    if (!ctx.budgets.length) {
      out.push("No budgets are configured yet, so there are no budget thresholds or forecasts to assess.");
    } else {
      const sorted = [...ctx.budgets].sort((a, b) => b.spendPct - a.spendPct);
      out.push("Budget status (highest utilization first):");
      for (const b of sorted.slice(0, 6)) {
        out.push(
          `• ${b.name} (${b.team}): ${money(b.mtdSpend)} spent of ${money(b.amount)} (${b.spendPct}%), forecast ${money(b.forecast)} (${b.forecastPct}%) — ${b.status}.`
        );
      }
    }
    return out.join("\n");
  }

  if (/waste|idle|rightsiz|right-size|unused|utiliz|optimi[sz]/.test(lower)) {
    if (!ctx.idleAssets.length) {
      out.push("No idle assets below 45% utilization with meaningful 30-day spend were found in the asset ledger.");
    } else {
      const wasted = ctx.idleAssets.reduce((s, a) => s + a.wasted30d, 0);
      out.push(`Found ${ctx.idleAssets.length} underutilized asset(s) with about ${money(wasted)}/30d of estimated idle spend.`);
      for (const a of ctx.idleAssets.slice(0, 6)) {
        out.push(`• ${a.name} (${a.service}, ${a.region}): ${money(a.cost30d)}/30d at ${a.utilization}% utilization — ~${money(a.wasted30d)} idle.`);
      }
    }
    out.push("Next: confirm utilization in the Assets / Recommendations views before resizing or stopping resources.");
    return out.join("\n");
  }

  // Default: spend drivers and week-over-week movement.
  const pct = ctx.totals.weekChangePct;
  out.push(
    `AWS cost summary (last 30 days): ${money(ctx.totals.last30d)} total. Last 7 days: ${money(ctx.totals.last7d)} vs prior 7 days ${money(ctx.totals.prev7d)} (${pct >= 0 ? "+" : ""}${pct}% WoW).`
  );
  out.push("Top services by 30-day spend:");
  for (const s of ctx.services.slice(0, 6)) {
    out.push(`• ${s.service}: ${money(s.last30d)} (${s.weekChangePct >= 0 ? "+" : ""}${s.weekChangePct}% WoW)`);
  }
  const movers = ctx.services
    .filter((s) => s.prev7d > 0 || s.last7d > 0)
    .map((s) => ({ service: s.service, delta: s.last7d - s.prev7d, pct: s.weekChangePct }))
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
    .slice(0, 3);
  if (movers.length) {
    out.push("Biggest week-over-week movers:");
    for (const m of movers) {
      out.push(`• ${m.service}: ${m.delta >= 0 ? "+" : ""}${money(m.delta)} (${m.pct >= 0 ? "+" : ""}${m.pct}%).`);
    }
  }
  if (ctx.regions.length) {
    out.push(`Top region: ${ctx.regions[0].region} at ${money(ctx.regions[0].cost)} over 30 days.`);
  }
  if (ctx.anomalies.length) {
    const top = ctx.anomalies[0];
    out.push(`Largest detected anomaly: ${top.customer} ${top.type} in ${top.region} (${money(top.incrementalCost)} incremental).`);
  }
  out.push("Next: ask about anomalies, budgets, idle waste, or a specific service or region.");
  return out.join("\n");
}

async function askBedrock(conn: AwsConnection, prompt: string, context: string): Promise<{ answer: string; model: string }> {
  const model = getBedrockModelId();
  const client = new BedrockRuntimeClient({
    region: conn.region,
    ...(conn.accessKeyId && conn.secretAccessKey
      ? {
          credentials: {
            accessKeyId: conn.accessKeyId,
            secretAccessKey: conn.secretAccessKey,
            ...(conn.sessionToken ? { sessionToken: conn.sessionToken } : {}),
          },
        }
      : { credentials: fromNodeProviderChain() }),
  });
  const response = await client.send(
    new ConverseCommand({
      modelId: model,
      system: [{ text: SYSTEM_PROMPT }],
      messages: [
        {
          role: "user",
          content: [{ text: `Live FinOps context:\n${context}\n\nQuestion: ${prompt}` }],
        },
      ],
      inferenceConfig: { maxTokens: 900 },
    })
  );
  const answer = (response.output?.message?.content || [])
    .map((part) => ("text" in part && typeof part.text === "string" ? part.text : ""))
    .filter(Boolean)
    .join("\n")
    .trim();
  if (!answer) throw new Error("Amazon Bedrock returned an empty response");
  return { answer, model };
}

export async function askAwsFinOpsCopilot(prompt: string): Promise<CopilotAnswer> {
  const conn = await resolveAwsConnection();
  const { data, citations } = await buildFinOpsContext(prompt, conn);

  if (conn.hasCredentials) {
    try {
      const context = formatContext(data);
      const result = await askBedrock(conn, prompt, context);
      return {
        answer: result.answer,
        citations,
        engine: "amazon-bedrock",
        model: result.model,
        region: conn.region,
        configured: true,
      };
    } catch (err) {
      console.error("[aws-copilot] Bedrock invocation failed:", err);
    }
  }

  return {
    answer: localAnswer(prompt, data),
    citations,
    engine: "local-finops-engine",
    model: null,
    region: conn.region,
    configured: conn.hasCredentials,
    note: conn.hasCredentials
      ? "Amazon Bedrock was unavailable for this request (check BEDROCK_MODEL_ID and bedrock:InvokeModel permissions). Fell back to local FinOps analysis."
      : "No AWS credentials were found for Bedrock. Add or connect an AWS account with bedrock:InvokeModel access to enable AI answers.",
  };
}
