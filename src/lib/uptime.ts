import { seeded } from "@/lib/mock";
import { isMockEnabled } from "@/lib/mock-mode";

const SERVICES = ["checkout-api", "orders-svc", "payments-gw", "auth-svc", "search-api", "inventory-svc", "api-gateway", "frontend"];
const REGIONS = ["us-east-1", "eu-west-1", "ap-south-1"];

export interface UptimeCheck {
  id: string;
  service: string;
  region: string;
  type: "HTTP" | "TCP";
  endpoint: string;
  status: "up" | "down";
  availabilityPct: number;
  avgLatencyMs: number;
  lastChecked: string;
  incidentCount: number;
  trend: number[];
  message: string;
}

export async function listUptimeChecks(): Promise<{ checks: UptimeCheck[]; summary: { total: number; up: number; down: number; avgAvailability: number; avgLatencyMs: number; incidents30d: number } }> {
  if (!isMockEnabled()) {
    return { checks: [], summary: { total: 0, up: 0, down: 0, avgAvailability: 0, avgLatencyMs: 0, incidents30d: 0 } };
  }
  const checks: UptimeCheck[] = [];
  let idx = 0;
  for (const svc of SERVICES) {
    const regions = REGIONS.slice(0, svc === "checkout-api" || svc === "search-api" ? 2 : 1);
    for (const region of regions) {
      idx += 1;
      const rnd = seeded("uptime:" + svc + ":" + region);
      const down = rnd.chance(0.12);
      const availability = down ? rnd.float(96.5, 99.2) : rnd.float(99.4, 100);
      const latency = Math.round(rnd.float(28, 480) * 10) / 10;
      const incidents = rnd.int(0, down ? 4 : 2);
      const trend = Array.from({ length: 30 }, (_, i) => {
        const dayUp = seeded("uptime:" + svc + ":" + region + ":d" + i).chance(down ? 0.93 : 0.999);
        return dayUp ? 1 : 0;
      });
      const lastCheckedMin = rnd.int(1, 12);
      checks.push({
        id: "chk-" + idx,
        service: svc,
        region,
        type: rnd.chance(0.8) ? "HTTP" : "TCP",
        endpoint: svc === "frontend" ? "https://app.example.com/healthz" : `https://${svc}.internal/healthz`,
        status: down ? "down" : "up",
        availabilityPct: Math.round(availability * 100) / 100,
        avgLatencyMs: latency,
        lastChecked: new Date(Date.now() - lastCheckedMin * 60000).toISOString(),
        incidentCount: incidents,
        trend,
        message: down ? "Check failed — connection timeout after 10s" : "OK (200)",
      });
    }
  }

  const summary = {
    total: checks.length,
    up: checks.filter((c) => c.status === "up").length,
    down: checks.filter((c) => c.status === "down").length,
    avgAvailability: Math.round((checks.reduce((a, c) => a + c.availabilityPct, 0) / Math.max(1, checks.length)) * 100) / 100,
    avgLatencyMs: Math.round((checks.reduce((a, c) => a + c.avgLatencyMs, 0) / Math.max(1, checks.length)) * 10) / 10,
    incidents30d: checks.reduce((a, c) => a + c.incidentCount, 0),
  };

  return { checks, summary };
}
