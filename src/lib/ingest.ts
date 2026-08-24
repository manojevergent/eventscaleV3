// Cost/event ingestion. API handlers call enqueueCostRows(); rows are either
// accepted by the BullMQ queue (drained by the standalone worker) or written
// directly to ClickHouse when Redis is not reachable, so the app degrades
// gracefully in demo mode.

import { ingestQueue } from "@/lib/queue";
import { clickhouse } from "@/lib/clickhouse";

export interface CostIngestRow {
  timestamp: string;
  resourceId: string;
  accountId: string;
  region: string;
  service: string;
  costUsd: number;
}

export interface IngestResult {
  accepted: number;
  queued: boolean;
}

const CHUNK = 5000;

export async function enqueueCostRows(rows: CostIngestRow[]): Promise<IngestResult> {
  if (!rows.length) return { accepted: 0, queued: false };
  try {
    await ingestQueue.add("cost-rows", { rows });
    return { accepted: rows.length, queued: true };
  } catch (err) {
    console.warn("[ingest] queue unavailable — writing directly to ClickHouse:", String(err).slice(0, 200));
    await insertCostRows(rows);
    return { accepted: rows.length, queued: false };
  }
}

export async function insertCostRows(rows: CostIngestRow[]): Promise<void> {
  if (!rows.length) return;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK);
    const values = slice
      .map((r) => {
        const ts = r.timestamp || new Date().toISOString().slice(0, 19).replace("T", " ");
        return `('${esc(ts)}', '${esc(r.resourceId)}', '${esc(r.accountId)}', '${esc(r.region)}', '${esc(r.service)}', ${Number(r.costUsd).toFixed(6)})`;
      })
      .join(", ");
    await clickhouse.command({
      query: `INSERT INTO eventscale.resource_cost (timestamp, resource_id, account_id, region, service, cost_usd) VALUES ${values}`,
    });
  }
}

function esc(s: string): string {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\u0000/g, "");
}
