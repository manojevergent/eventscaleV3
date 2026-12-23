// Next.js runtime instrumentation entrypoint.
// Called once per server instance at startup. The NodeSDK is not compatible
// with the edge runtime, so the real setup lives in instrumentation.node.ts and
// is only imported when Next runs on the Node.js runtime.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./instrumentation.node");
    const { ensureSchema } = await import("./lib/schema");
    await ensureSchema();
    const { ensureBootstrapAdmin } = await import("./lib/users");
    await ensureBootstrapAdmin();
    const { startScrapeScheduler } = await import("./lib/scrape-scheduler");
    await startScrapeScheduler();
  }
}
