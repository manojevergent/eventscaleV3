import type { MockAsset } from "@/lib/mock";

export interface AzureConfig {
  demo?: boolean;
  tenantId?: string;
  clientId?: string;
  clientSecret?: string;
  subscriptionId?: string;
  regions?: string[];
}

export function isAzureConfigured(config: AzureConfig): boolean {
  return !config?.demo && !!(config.tenantId && config.clientId && config.clientSecret && config.subscriptionId);
}

async function azureToken(config: AzureConfig): Promise<string> {
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: config.clientId!,
    client_secret: config.clientSecret!,
    scope: "https://management.azure.com/.default",
  });
  const res = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(config.tenantId!)}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const json = (await res.json()) as { access_token?: string; error_description?: string };
  if (!res.ok || !json.access_token) throw new Error(json.error_description || "Azure token request failed");
  return json.access_token;
}

export async function scrapeAzure(config: AzureConfig): Promise<MockAsset[]> {
  if (!isAzureConfigured(config)) {
    const { genAwsAssets } = await import("@/lib/mock");
    const { isMockEnabled } = await import("@/lib/mock-mode");
    return isMockEnabled() ? genAwsAssets("azure-demo", config.regions).map((a) => ({ ...a, service: "Azure " + a.service })) : [];
  }
  const token = await azureToken(config);
  const sub = config.subscriptionId!;
  const res = await fetch(
    `https://management.azure.com/subscriptions/${encodeURIComponent(sub)}/providers/Microsoft.Compute/virtualMachines?api-version=2024-03-01`,
    { headers: { Authorization: "Bearer " + token } }
  );
  const json = (await res.json()) as { value?: Array<{ id: string; name: string; location: string; properties?: { hardwareProfile?: { vmSize?: string } } }> };
  if (!res.ok) throw new Error("Azure ARM list VMs failed: " + res.status);
  return (json.value || []).map((vm) => ({
    service: "Azure Virtual Machines",
    resourceId: vm.id,
    region: vm.location,
    name: vm.name,
    resourceType: vm.properties?.hardwareProfile?.vmSize || "VM",
    metadata: { vm_size: vm.properties?.hardwareProfile?.vmSize, subscription: sub },
    estMonthlyCost: 0,
  }));
}
