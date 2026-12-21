// Pure client-safe constants & types for regions and drill-down
// No Node.js / ClickHouse dependencies

export type DrillLevel = "region" | "customer" | "hourly";

export const REGION_NAMES: Record<string, string> = {
  "us-east-1": "US East (N. Virginia)",
  "us-east-2": "US East (Ohio)",
  "us-west-1": "US West (N. California)",
  "us-west-2": "US West (Oregon)",
  "eu-west-1": "EU (Ireland)",
  "eu-west-2": "EU (London)",
  "eu-west-3": "EU (Paris)",
  "eu-central-1": "EU (Frankfurt)",
  "eu-north-1": "EU (Stockholm)",
  "ap-south-1": "Asia Pacific (Mumbai)",
  "ap-south-2": "Asia Pacific (Hyderabad)",
  "ap-southeast-1": "Asia Pacific (Singapore)",
  "ap-southeast-2": "Asia Pacific (Sydney)",
  "ap-northeast-1": "Asia Pacific (Tokyo)",
  "ap-northeast-2": "Asia Pacific (Seoul)",
  "ap-northeast-3": "Asia Pacific (Osaka)",
  "ca-central-1": "Canada (Central)",
  "sa-east-1": "South America (São Paulo)",
  "me-south-1": "Middle East (Bahrain)",
  global: "Global (CloudFront/Route53)",
  NoRegion: "Global Services / Tax / Support",
};

export const COLOR_PALETTE = [
  "#2563eb", // blue
  "#7c3aed", // violet
  "#0891b2", // cyan
  "#059669", // emerald
  "#d97706", // amber
  "#dc2626", // red
  "#db2777", // pink
  "#4f46e5", // indigo
  "#0284c7", // sky
  "#16a34a", // green
  "#ea580c", // orange
  "#9333ea", // purple
  "#64748b", // slate
];

export function getRegionLabel(region: string): string {
  return REGION_NAMES[region] || region;
}

export function normalizeAwsService(svc: string): string {
  const s = String(svc || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (s.includes("elasticcompute") || s.includes("ec2") || s.includes("computecloud")) return "AmazonEC2";
  if (s.includes("relationaldatabase") || s.includes("rds")) return "AmazonRDS";
  if (s.includes("simplestorage") || s.includes("s3")) return "AmazonS3";
  if (s.includes("elasticloadbalancing") || s.includes("elb") || s.includes("loadbalancing")) return "AmazonElasticLoadBalancing";
  if (s.includes("lambda")) return "AWSLambda";
  if (s.includes("dynamodb")) return "AmazonDynamoDB";
  if (s.includes("elasticcontainer") || s.includes("ecs") || s.includes("eks")) return "AmazonECS";
  if (s.includes("cloudwatch")) return "AmazonCloudWatch";
  if (s.includes("route53")) return "AmazonRoute53";
  if (s.includes("simplenotification") || s.includes("sns")) return "AmazonSNS";
  return svc;
}

export interface RegionSummary {
  region: string;
  regionName: string;
  provider: string;
  totalCost: number;
  sharePct: number;
  customerCount: number;
  assetCount: number;
  topCustomer: string;
  hourlyAvg: number;
  trendPct: number;
  topServices: Array<{ service: string; cost: number; sharePct: number }>;
}

export interface CustomerInRegionSummary {
  customer: string;
  customerId: string;
  region: string;
  regionName: string;
  totalCost: number;
  sharePct: number;
  assetCount: number;
  hourlyAvg: number;
  trendPct: number;
  topServices: Array<{ service: string; cost: number; sharePct: number }>;
}

export interface HourlyRow {
  timestamp: string;
  date: string;
  hour: number;
  cost: number;
  topService: string;
  serviceBreakdown: Array<{ service: string; cost: number; sharePct: number }>;
  deltaPrevPct: number;
}

export interface AssetLegendRow {
  asgName: string;
  customer: string;
  service: string;
  region: string;
  instanceCount: number;
  instanceTypes: string[];
  monthlySpend: number;
  trendPct: number;
  scaled: "up" | "down" | "steady";
}

export interface RegionDrilldownPayload {
  level: DrillLevel;
  selectedRegion?: string;
  selectedCustomer?: string;
  days: number;
  granularity?: "hourly" | "daily";
  from: string;
  to: string;
  summary: {
    totalSpend: number;
    activeRegions: number;
    activeCustomers: number;
    activeAssets: number;
    hourlyAvg: number;
    peakHourlyCost: number;
    peakTimestamp: string;
  };
  timeseries: Array<{
    time: string;
    total: number;
    [key: string]: string | number;
  }>;
  seriesKeys: Array<{ key: string; label: string; color: string; totalCost: number }>;
  regionsTable?: RegionSummary[];
  customersTable?: CustomerInRegionSummary[];
  hourlyTable?: HourlyRow[];
  assetLegend?: AssetLegendRow[];
}
