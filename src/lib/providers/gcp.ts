// GCP integration via googleapis (already installed). Demo fallback when no
// service-account credentials are configured.

import { genGcpAssets, MockAsset } from "@/lib/mock";
import type { GoogleAuth } from "googleapis-common";
import { hoursInMonth } from "@/lib/instance-catalog";

export interface GcpConfig {
  demo?: boolean;
  projectId?: string;
  clientEmail?: string;
  privateKey?: string;
  regions?: string[];
  scopes?: string[];
}

export function isGcpConfigured(config: GcpConfig): boolean {
  return !config?.demo && !!(config?.clientEmail && config?.privateKey && config?.projectId);
}

async function auth(config: GcpConfig): Promise<GoogleAuth> {
  const { GoogleAuth: GoogleAuthCtor } = await import("google-auth-library");
  return new GoogleAuthCtor({
    projectId: config.projectId,
    credentials: {
      client_email: config.clientEmail,
      private_key: config.privateKey?.replace(/\\n/g, "\n"),
    },
    scopes: ["https://www.googleapis.com/auth/cloud-platform"],
  }) as unknown as GoogleAuth;
}

export async function scrapeGcp(config: GcpConfig): Promise<MockAsset[]> {
  if (!isGcpConfigured(config)) {
    return genGcpAssets(config.projectId || "gcp-demo", config.regions);
  }

  const assets: MockAsset[] = [];
  const push = (service: string, region: string, resourceId: string, name: string, type: string, metadata: Record<string, unknown>, cost: number) =>
    assets.push({ service, resourceId, region, name, resourceType: type, metadata, estMonthlyCost: Math.round(cost * 100) / 100 });

  const regions = config.regions?.length ? config.regions : ["us-central1", "us-east1", "europe-west1"];

  try {
    const { google } = await import("googleapis");
    const authClient = await auth(config);
    const zones = regions.map((r) => `${r}-a`);
    for (const zone of zones.slice(0, 3)) {
      try {
        const compute = google.compute({ version: "v1", auth: authClient });
        const instances = await compute.instances.list({ project: config.projectId!, zone });
        (instances.data.items || []).forEach((i) => {
          const name = i.name!;
          push("Compute Engine", zone, name, name, i.machineType?.split("/").pop() || "instance", { status: i.status, tags: i.labels || {} }, 0.05 * hoursInMonth());
        });
      } catch {}
    }
    try {
      const compute = google.compute({ version: "v1", auth: authClient });
      const storage = google.storage({ version: "v1", auth: authClient });
      const buckets = await storage.buckets.list({ project: config.projectId! });
      (buckets.data.items || []).forEach((b) =>
        push("Cloud Storage", "multi-region", b.name!, b.name!, "Bucket", {}, 0.03 * hoursInMonth())
      );
      void compute;
    } catch {}
    try {
      const sqladmin = google.sqladmin({ version: "v1beta4", auth: authClient });
      const dbs = await sqladmin.instances.list({ project: config.projectId! });
      (dbs.data.items || []).forEach((d) =>
        push("Cloud SQL", d.region || "us-central1", d.name!, d.name!, d.databaseVersion || "SQL", { tier: d.settings?.tier }, 0.12 * hoursInMonth())
      );
    } catch {}
  } catch (err) {
    console.error("[gcp] scrape failed, using demo:", err);
    return genGcpAssets(config.projectId || "gcp-demo", config.regions);
  }
  return assets;
}
