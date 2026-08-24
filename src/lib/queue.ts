import { Queue } from "bullmq";
import { withSpan, recordQueueJob } from "@/lib/otel";

const redis = {
  host: process.env.REDIS_HOST || "localhost",
  port: Number(process.env.REDIS_PORT || 6379),
  password: process.env.REDIS_PASSWORD || undefined,
  connectTimeout: 3000,
  maxRetriesPerRequest: null,
  ...(process.env.REDIS_TLS === "true" ? { tls: {} } : {}),
};

// Retain only the most recent completed/failed jobs so Redis storage stays
// bounded — otherwise every finished job (with its full row payload) lives
// forever in the queue keys.
const defaultJobOptions = { removeOnComplete: 100, removeOnFail: 500 };

export const backupQueue = new Queue("eventscale-backups", { connection: redis, defaultJobOptions });

// Cost/event ingest: API handlers enqueue rows here and a standalone worker
// (node ingest-worker.mjs) drains them into ClickHouse. Falls back to a direct
// write when Redis is unavailable so the demo keeps working without a broker.
export const ingestQueue = new Queue("eventscale-ingest", { connection: redis, defaultJobOptions });

// Wrap Queue.add so every enqueue shows up as a span in the trace.
for (const queue of [backupQueue, ingestQueue]) {
  const originalAdd = queue.add.bind(queue);
  queue.add = (name, data, opts) =>
    withSpan("bullmq.add", () => originalAdd(name, data, opts), {
      "messaging.system": "redis",
      "messaging.operation.type": "send",
      "messaging.destination.name": queue.name,
      "bullmq.job.name": name,
    })
      .then((res) => {
        recordQueueJob({ queue: queue.name, name: String(name) });
        return res;
      })
      .catch((err) => {
        recordQueueJob({ queue: queue.name, name: String(name), status: "error" });
        throw err;
      });
}
