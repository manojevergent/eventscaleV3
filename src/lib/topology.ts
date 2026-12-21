import { seeded } from "@/lib/mock";
import { isMockEnabled } from "@/lib/mock-mode";

export type NodeType = "frontend" | "gateway" | "service" | "data";

export interface TopologyNode {
  id: string;
  name: string;
  type: NodeType;
  region: string;
  language: string;
  apdex: number;
  errorRate: number;
  latencyMs: number;
  throughput: number;
  health: "healthy" | "degraded" | "critical";
  layer: number;
}

export interface TopologyEdge {
  from: string;
  to: string;
  callsPerMin: number;
  errorRate: number;
  p95Ms: number;
}

const SERVICE_DEFS: Array<{ id: string; name: string; type: NodeType; layer: number }> = [
  { id: "frontend", name: "Frontend", type: "frontend", layer: 0 },
  { id: "api-gateway", name: "API Gateway", type: "gateway", layer: 1 },
  { id: "auth-svc", name: "Auth Service", type: "service", layer: 2 },
  { id: "checkout-api", name: "Checkout API", type: "service", layer: 2 },
  { id: "orders-svc", name: "Orders Service", type: "service", layer: 3 },
  { id: "payments-gw", name: "Payments Gateway", type: "service", layer: 3 },
  { id: "search-api", name: "Search API", type: "service", layer: 3 },
  { id: "inventory-svc", name: "Inventory Service", type: "service", layer: 4 },
  { id: "data-warehouse", name: "Data Warehouse", type: "data", layer: 5 },
];

const EDGES: Array<[string, string]> = [
  ["frontend", "api-gateway"],
  ["api-gateway", "auth-svc"],
  ["api-gateway", "checkout-api"],
  ["api-gateway", "search-api"],
  ["checkout-api", "orders-svc"],
  ["checkout-api", "payments-gw"],
  ["orders-svc", "inventory-svc"],
  ["search-api", "inventory-svc"],
  ["data-warehouse", "checkout-api"],
  ["data-warehouse", "orders-svc"],
];

const REGIONS = ["us-east-1", "eu-west-1", "ap-south-1"];
const LANGUAGES: Record<string, string> = {
  frontend: "react",
  "api-gateway": "go",
  "auth-svc": "node",
  "checkout-api": "node",
  "orders-svc": "java",
  "payments-gw": "go",
  "search-api": "python",
  "inventory-svc": "python",
  "data-warehouse": "sql",
};

export async function getTopology(): Promise<{ nodes: TopologyNode[]; edges: TopologyEdge[] }> {
  if (!isMockEnabled()) return { nodes: [], edges: [] };
  const force: Record<string, { errorRate: number; apdex: number }> = {
    "payments-gw": { errorRate: 2.1, apdex: 0.61 },
    "inventory-svc": { errorRate: 0.9, apdex: 0.74 },
  };

  const nodes: TopologyNode[] = SERVICE_DEFS.map((d, i) => {
    const rnd = seeded("topo:" + d.id);
    const forced = force[d.id];
    const errorRate = forced?.errorRate ?? rnd.float(0.1, 0.7);
    const apdex = forced?.apdex ?? rnd.float(0.85, 0.99);
    const latencyMs = Math.round(rnd.float(35, 420) * 10) / 10;
    const health: TopologyNode["health"] = errorRate > 1.5 ? "critical" : errorRate > 0.7 ? "degraded" : "healthy";
    return {
      id: d.id,
      name: d.name,
      type: d.type,
      region: REGIONS[i % REGIONS.length],
      language: LANGUAGES[d.id] || "node",
      apdex: Math.round(apdex * 100) / 100,
      errorRate: Math.round(errorRate * 100) / 100,
      latencyMs,
      throughput: Math.round(rnd.float(200, 9000)),
      health,
      layer: d.layer,
    };
  });

  const edges: TopologyEdge[] = EDGES.map(([from, to]) => {
    const rnd = seeded("topo:edge:" + from + ">" + to);
    const callsPerMin = Math.round(rnd.float(60, 4200));
    const errorRate = Math.round(rnd.float(0.05, 1.2) * 100) / 100;
    const p95Ms = Math.round(rnd.float(80, 1100));
    return { from, to, callsPerMin, errorRate, p95Ms };
  });

  return { nodes, edges };
}
