// Lightweight OpenTelemetry helpers for app-level instrumentation.
// All functions are safe no-ops when the SDK is not initialized
// (@opentelemetry/api falls back to a no-op tracer).

import { trace, type Attributes, type Span } from "@opentelemetry/api";
import { metrics } from "@opentelemetry/api";

const tracer = trace.getTracer("eventscale-app");
const meter = metrics.getMeter("eventscale-app");

/**
 * Runs `fn` inside a new child span of the current context. The span is ended
 * automatically and annotated with `error`/`error.type` on failure. Returns the
 * result of `fn` (or rethrows).
 */
export async function withSpan<T>(
  name: string,
  fn: (span: Span) => Promise<T>,
  attributes?: Attributes,
): Promise<T> {
  return tracer.startActiveSpan(name, async (span) => {
    if (attributes) span.setAttributes(attributes);
    try {
      return await fn(span);
    } catch (err) {
      span.recordException(err instanceof Error ? err : new Error(String(err)));
      span.setStatus({ code: 2 /* ERROR */ });
      throw err;
    } finally {
      span.end();
    }
  });
}

/** Returns the app tracer for ad-hoc span creation. */
export function getTracer() {
  return tracer;
}

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------

const appMetrics = {
  dbQueries: meter.createCounter("eventscale.db.queries", {
    description: "Database operations by type and status",
  }),
  dbQueryDuration: meter.createHistogram("eventscale.db.query.duration", {
    description: "Database operation duration in milliseconds",
    unit: "ms",
  }),
  queueJobs: meter.createCounter("eventscale.queue.jobs", {
    description: "Jobs enqueued by queue and name",
  }),
  httpRequests: meter.createCounter("eventscale.http.requests", {
    description: "Incoming HTTP requests by method and route",
  }),
  httpRequestDuration: meter.createHistogram("eventscale.http.request.duration", {
    description: "Incoming HTTP request duration in milliseconds",
    unit: "ms",
  }),
};

export interface DbOpResult {
  operation: string;
  status?: "ok" | "error";
  durationMs?: number;
}

/** Records a database operation counter + duration histogram. */
export function recordDbOp({ operation, status = "ok", durationMs }: DbOpResult): void {
  appMetrics.dbQueries.add(1, { operation, status });
  if (durationMs !== undefined) {
    appMetrics.dbQueryDuration.record(durationMs, { operation, status });
  }
}

export interface QueueJobResult {
  queue: string;
  name: string;
  status?: "ok" | "error";
}

/** Records a queue job counter. */
export function recordQueueJob({ queue, name, status = "ok" }: QueueJobResult): void {
  appMetrics.queueJobs.add(1, { queue, name, status });
}

export interface HttpRequestResult {
  method: string;
  route: string;
  status?: string;
  durationMs?: number;
}

/** Records an HTTP request counter + duration histogram. */
export function recordHttpRequest({ method, route, status = "2xx", durationMs }: HttpRequestResult): void {
  appMetrics.httpRequests.add(1, { method, route, status });
  if (durationMs !== undefined) {
    appMetrics.httpRequestDuration.record(durationMs, { method, route, status });
  }
}