// Named templates for capacity planner configurations. Lets capacity planners
// save a configuration (engine, region, concurrency, RPS, fleet, headroom)
// under a template name, optionally tied to a customer + region, so teams can
// recall "what was used before" for a given customer / region / concurrency.

import { clickhouse } from "@/lib/clickhouse";
import type { DbEngine, PlannerInput, FleetNode } from "@/lib/capacity-planner";

export interface PlannerTemplate {
  id: string;
  name: string;
  customer: string;
  region: string;
  engine: DbEngine;
  config: string; // JSON of a PlannerTemplateConfig
  createdAt?: string;
  updatedAt?: string;
}

export interface PlannerTemplateConfig {
  eventName: string;
  engine: DbEngine;
  region: string;
  concurrency: number;
  requestsPerConcurrentPerSec: number;
  queriesPerRequest: number;
  readRatio: number;
  headroomPct: number;
  awsMultiAz?: boolean;
  fleet: FleetNode[];
}

export function toPlannerInput(t: PlannerTemplate): PlannerInput {
  const c = JSON.parse(t.config || "{}") as Partial<PlannerTemplateConfig>;
  return {
    eventName: c.eventName || t.name || "Planned event",
    engine: c.engine || t.engine || "tidb",
    concurrency: c.concurrency ?? 1000,
    requestsPerConcurrentPerSec: c.requestsPerConcurrentPerSec ?? 2,
    queriesPerRequest: c.queriesPerRequest ?? 8,
    readRatio: c.readRatio ?? 0.9,
    headroomPct: c.headroomPct ?? 20,
    awsMultiAz: c.awsMultiAz ?? true,
    fleet: c.fleet || [],
  };
}

export function fromPlannerInput(input: PlannerInput, region: string): PlannerTemplateConfig {
  return {
    eventName: input.eventName,
    engine: input.engine,
    region,
    concurrency: input.concurrency,
    requestsPerConcurrentPerSec: input.requestsPerConcurrentPerSec,
    queriesPerRequest: input.queriesPerRequest,
    readRatio: input.readRatio,
    headroomPct: input.headroomPct,
    awsMultiAz: input.awsMultiAz,
    fleet: input.fleet,
  };
}

interface TemplateRow {
  id: string;
  name: string;
  customer: string;
  region: string;
  engine: DbEngine;
  config: string;
  created_at?: string;
  updated_at?: string;
}

export function toTemplates(row: TemplateRow[]): PlannerTemplate[] {
  return row.map((r) => ({
    id: r.id,
    name: r.name,
    customer: r.customer || "",
    region: r.region || "",
    engine: r.engine || "tidb",
    config: r.config || "{}",
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

function esc(s: string): string {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\u0000/g, "");
}

export async function listPlannerTemplates(filter?: {
  customer?: string;
  region?: string;
  engine?: string;
}): Promise<PlannerTemplate[]> {
  const where: string[] = [];
  if (filter?.customer) where.push(`customer = '${esc(filter.customer)}'`);
  if (filter?.region) where.push(`region = '${esc(filter.region)}'`);
  if (filter?.engine) where.push(`engine = '${esc(filter.engine)}'`);
  const cond = where.length ? `WHERE ${where.join(" AND ")}` : "";
  try {
    const res = await clickhouse.query({
      query: `SELECT id, name, customer, region, engine, config, created_at, updated_at
        FROM eventscale.planner_templates ${cond}
        ORDER BY updated_at DESC LIMIT 100`,
      format: "JSONEachRow",
    });
    return toTemplates((await res.json()) as TemplateRow[]);
  } catch (err) {
    console.error("[planner-templates] list failed:", err);
    return [];
  }
}

export async function getPlannerTemplate(id: string): Promise<PlannerTemplate | null> {
  try {
    const res = await clickhouse.query({
      query: `SELECT id, name, customer, region, engine, config, created_at, updated_at
        FROM eventscale.planner_templates WHERE id = '${esc(id)}' LIMIT 1`,
      format: "JSONEachRow",
    });
    const rows = toTemplates((await res.json()) as TemplateRow[]);
    return rows[0] || null;
  } catch (err) {
    console.error("[planner-templates] get failed:", err);
    return null;
  }
}

export async function savePlannerTemplate(
  t: Partial<PlannerTemplate> & { name: string },
): Promise<PlannerTemplate> {
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  const id = t.id || `tpl-${crypto.randomUUID().slice(0, 8)}`;
  const existing = await getPlannerTemplate(id);
  if (existing) {
    const name = t.name || existing.name;
    const customer = t.customer ?? existing.customer;
    const region = t.region ?? existing.region;
    const engine = (t.engine || existing.engine) as DbEngine;
    const config = t.config ?? existing.config;
    await clickhouse.command({
      query: `INSERT INTO eventscale.planner_templates (id, name, customer, region, engine, config, created_at, updated_at)
        VALUES ('${esc(id)}', '${esc(name)}', '${esc(customer)}', '${esc(region)}', '${esc(engine)}', '${esc(config)}', '${esc(existing.createdAt || now)}', '${now}')`,
    });
    return { id, name, customer, region, engine, config, createdAt: existing.createdAt, updatedAt: now };
  }
  const customer = t.customer || "";
  const region = t.region || "";
  const engine = (t.engine || "tidb") as DbEngine;
  const config = t.config || "{}";
  await clickhouse.command({
    query: `INSERT INTO eventscale.planner_templates (id, name, customer, region, engine, config, created_at, updated_at)
      VALUES ('${esc(id)}', '${esc(t.name)}', '${esc(customer)}', '${esc(region)}', '${esc(engine)}', '${esc(config)}', '${now}', '${now}')`,
  });
  return { id, name: t.name, customer, region, engine, config, createdAt: now, updatedAt: now };
}

export async function deletePlannerTemplate(id: string): Promise<boolean> {
  try {
    await clickhouse.command({
      query: `ALTER TABLE eventscale.planner_templates DELETE WHERE id = '${esc(id)}'`,
    });
    return true;
  } catch (err) {
    console.error("[planner-templates] delete failed:", err);
    return false;
  }
}
