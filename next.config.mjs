import { execFileSync } from "node:child_process";

/** Read the short Git commit at build time so the sidebar can show it. */
function buildCommit() {
  if (process.env.NEXT_PUBLIC_COMMIT_SHA) return process.env.NEXT_PUBLIC_COMMIT_SHA.trim();
  try {
    // `safe.directory=*` ensures builds run as root (while the repo is owned
    // by the eventscale user) can still read the checked-out commit.
    return execFileSync("git", ["-c", "safe.directory=*", "rev-parse", "--short=7", "HEAD"], {
      cwd: process.cwd(),
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  } catch {
    return "unknown";
  }
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  env: {
    NEXT_PUBLIC_COMMIT_SHA: buildCommit(),
  },
  serverExternalPackages: [
    "bullmq",
    "ioredis",
    "@opentelemetry/api",
    "@opentelemetry/api-logs",
    "@opentelemetry/sdk-node",
    "@opentelemetry/sdk-trace-node",
    "@opentelemetry/sdk-logs",
    "@opentelemetry/resources",
    "@opentelemetry/semantic-conventions",
    "@opentelemetry/exporter-trace-otlp-http",
    "@opentelemetry/exporter-logs-otlp-http",
    "@opentelemetry/sdk-metrics",
    "@opentelemetry/exporter-metrics-otlp-http",
  ],
  experimental: {
    optimizePackageImports: ["lucide-react", "recharts", "date-fns"],
  },
  poweredByHeader: false,
};

export default nextConfig;
