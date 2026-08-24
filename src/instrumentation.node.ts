// OpenTelemetry setup for the Node.js runtime. Imported from
// instrumentation.ts only when NEXT_RUNTIME === "nodejs".
//
// Traces and logs are exported over OTLP/HTTP to OpenObserve, which exposes a
// standard OTLP ingest endpoint: POST /api/{org}/{stream}/_otel with Basic auth.
// Configure via OPENOBSERVE_* env vars (see .env.example). Setting the standard
// OTEL_EXPORTER_OTLP_*_ENDPOINT vars overrides the OpenObserve defaults.

import { NodeSDK } from "@opentelemetry/sdk-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-http";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from "@opentelemetry/semantic-conventions";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace-node";
import { BatchLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { SeverityNumber, logs, type LogRecord } from "@opentelemetry/api-logs";
import { diag, DiagConsoleLogger, DiagLogLevel } from "@opentelemetry/api";

const globalState = globalThis as unknown as { __otelSdk?: NodeSDK | null; __otelInited?: boolean };

function env(name: string): string | undefined {
  return process.env[name];
}

function intEnv(name: string, fallback: number): number {
  const raw = Number(env(name));
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

function openObserveBase(): string {
  return (env("OPENOBSERVE_URL") || "http://localhost:5080").replace(/\/+$/, "");
}

function openObserveAuthHeaders(): Record<string, string> | null {
  const token = env("OPENOBSERVE_TOKEN");
  const password = env("OPENOBSERVE_PASSWORD");
  if (!token && !password) return null;
  const user = env("OPENOBSERVE_USER") || "root@example.com";
  const secret = token || password!;
  const headers: Record<string, string> = {
    Authorization: "Basic " + Buffer.from(`${user}:${secret}`, "utf8").toString("base64"),
  };
  const stream = env("OPENOBSERVE_STREAM_NAME");
  if (stream) headers["stream-name"] = stream;
  return headers;
}

function tracesEndpoint(): string {
  const org = env("OPENOBSERVE_ORG") || "default";
  return `${openObserveBase()}/api/${org}/v1/traces`;
}

function logsEndpoint(): string {
  const org = env("OPENOBSERVE_ORG") || "default";
  return `${openObserveBase()}/api/${org}/v1/logs`;
}

function metricsEndpoint(): string {
  const org = env("OPENOBSERVE_ORG") || "default";
  return `${openObserveBase()}/api/${org}/v1/metrics`;
}

function buildSdk(headers: Record<string, string>): NodeSDK {
  const tracesUrl = env("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT") || tracesEndpoint();
  const logsUrl = env("OTEL_EXPORTER_OTLP_LOGS_ENDPOINT") || logsEndpoint();
  const metricsUrl = env("OTEL_EXPORTER_OTLP_METRICS_ENDPOINT") || metricsEndpoint();

  const traceExporter = new OTLPTraceExporter({
    url: tracesUrl,
    headers,
  });

  const logExporter = new OTLPLogExporter({
    url: logsUrl,
    headers,
  });

  const metricExporter = new OTLPMetricExporter({
    url: metricsUrl,
    headers,
  });

  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: env("OTEL_SERVICE_NAME") || "eventscale-app",
      [ATTR_SERVICE_VERSION]: env("npm_package_version") || "0.1.0",
      "deployment.environment": env("NODE_ENV") || "development",
    }),
    traceExporter,
    spanProcessors: [
      new BatchSpanProcessor(traceExporter, {
        scheduledDelayMillis: intEnv("OTEL_BSP_SCHEDULE_DELAY", 1000),
        maxExportBatchSize: intEnv("OTEL_BSP_MAX_EXPORT_BATCH_SIZE", 512),
      }),
    ],
    logRecordProcessors: [
      new BatchLogRecordProcessor({
        exporter: logExporter,
        scheduledDelayMillis: intEnv("OTEL_BLRP_SCHEDULE_DELAY", 1000),
        maxExportBatchSize: intEnv("OTEL_BLRP_MAX_EXPORT_BATCH_SIZE", 512),
      }),
    ],
    metricReaders: [
      new PeriodicExportingMetricReader({
        exporter: metricExporter,
        exportIntervalMillis: intEnv("OTEL_METRIC_EXPORT_INTERVAL", 30000),
      }),
    ],
  });

  return sdk;
}

let otelLogger: ReturnType<typeof logs.getLogger> | null = null;

function emitLog(severityText: string, severityNumber: SeverityNumber, args: unknown[]): void {
  if (!otelLogger) return;
  try {
    const body = args
      .map((arg) => {
        if (arg instanceof Error) return arg.stack || arg.message;
        if (typeof arg === "object" && arg !== null) {
          try {
            return JSON.stringify(arg);
          } catch {
            return String(arg);
          }
        }
        return String(arg);
      })
      .join(" ");
    const record: LogRecord = {
      severityText,
      severityNumber,
      body,
      timestamp: Date.now(),
      attributes: {
        "log.type": "application",
      },
    };
    otelLogger.emit(record);
  } catch {
    // Logging must never break the app.
  }
}

function hookConsole(): void {
  const inEmission = { value: false };

  const wrap =
    (level: "log" | "info" | "warn" | "error" | "debug") =>
    (...args: unknown[]) => {
      if (!inEmission.value) {
        inEmission.value = true;
        try {
          const severity: Record<typeof level, { text: string; num: SeverityNumber }> = {
            debug: { text: "DEBUG", num: SeverityNumber.DEBUG },
            info: { text: "INFO", num: SeverityNumber.INFO },
            log: { text: "INFO", num: SeverityNumber.INFO },
            warn: { text: "WARN", num: SeverityNumber.WARN },
            error: { text: "ERROR", num: SeverityNumber.ERROR },
          };
          emitLog(severity[level].text, severity[level].num, args);
        } finally {
          inEmission.value = false;
        }
      }
      originalConsole[level].apply(console, args);
    };

  const originalConsole = {
    log: console.log.bind(console),
    info: console.info.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console),
    debug: console.debug.bind(console),
  };
  console.log = wrap("log") as typeof console.log;
  console.info = wrap("info") as typeof console.info;
  console.warn = wrap("warn") as typeof console.warn;
  console.error = wrap("error") as typeof console.error;
  console.debug = wrap("debug") as typeof console.debug;
}

function initDiag(): void {
  const levelRaw = env("OTEL_LOG_LEVEL");
  const level =
    levelRaw === "off"
      ? DiagLogLevel.NONE
      : levelRaw === "debug"
        ? DiagLogLevel.DEBUG
        : levelRaw === "verbose"
          ? DiagLogLevel.VERBOSE
          : DiagLogLevel.ERROR;
  if (level !== DiagLogLevel.NONE) {
    diag.setLogger(new DiagConsoleLogger(), { logLevel: level });
  }
}

export function init(): NodeSDK | null {
  if (globalState.__otelInited) return globalState.__otelSdk ?? null;
  globalState.__otelInited = true;

  initDiag();

  if (env("OTEL_ENABLED") === "false") {
    return null;
  }

  const headers = openObserveAuthHeaders();
  const hasExplicitOtlp = !!(env("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT") || env("OTEL_EXPORTER_OTLP_ENDPOINT"));
  if (!headers && !hasExplicitOtlp) {
    console.warn("[otel] skipped — set OPENOBSERVE_TOKEN or OPENOBSERVE_PASSWORD (or OTEL_EXPORTER_OTLP_TRACES_ENDPOINT)");
    return null;
  }

  try {
    const sdk = buildSdk(headers || {});
    sdk.start();
    console.log(
      "[otel] traces -> " +
        (env("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT") || tracesEndpoint()) +
        " | logs -> " +
        (env("OTEL_EXPORTER_OTLP_LOGS_ENDPOINT") || logsEndpoint()) +
        " | metrics -> " +
        (env("OTEL_EXPORTER_OTLP_METRICS_ENDPOINT") || metricsEndpoint()) +
        " | auth=" +
        (env("OPENOBSERVE_TOKEN") ? "token" : env("OPENOBSERVE_PASSWORD") ? "password" : "none") +
        " | stream=" +
        (env("OPENOBSERVE_STREAM_NAME") || "default"),
    );

    // sdk.start() registers the SDK's LoggerProvider as the global provider
    // (sdk.js -> logs.setGlobalLoggerProvider), so this resolves to the OTLP
    // log pipeline that console.* messages are shipped through.
    otelLogger = logs.getLogger("eventscale-app");

    hookConsole();

    const shutdown = () => {
      try {
        void sdk.shutdown();
      } catch {
        // ignore
      }
    };
    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);

    globalState.__otelSdk = sdk;
    return sdk;
  } catch (err) {
    console.error("[otel] failed to start OpenTelemetry SDK", err);
    return null;
  }
}

const sdk = init();
export default sdk;