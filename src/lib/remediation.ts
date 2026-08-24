import { randomUUID } from "crypto";
import { chInsertRows, chSelect } from "@/lib/clickhouse";
import { ensureSchema } from "@/lib/schema";
import { getAccount } from "@/lib/accounts";
import { isAwsConfigured } from "@/lib/providers/aws";

export async function requestRemediation(input: {
  recommendationId: string;
  resourceId: string;
  action: string;
  accountId?: string;
  requestedBy: string;
  detail?: string;
}) {
  await ensureSchema();
  const id = "rem_" + randomUUID().replace(/-/g, "").slice(0, 16);
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  await chInsertRows("eventscale.remediation_requests", [
    {
      id,
      recommendation_id: input.recommendationId,
      account_id: input.accountId || "",
      resource_id: input.resourceId,
      action: input.action,
      status: "pending",
      requested_by: input.requestedBy,
      approved_by: "",
      detail: input.detail || "",
      dry_run: 1,
      created_at: now,
      updated_at: now,
    },
  ]);
  return id;
}

export async function listRemediations() {
  await ensureSchema();
  return chSelect<Record<string, string>>(
    `SELECT id, recommendation_id, account_id, resource_id, action, status, requested_by, approved_by, detail, dry_run, created_at, updated_at
     FROM eventscale.remediation_requests FINAL ORDER BY updated_at DESC LIMIT 100`
  );
}

async function load(id: string) {
  const rows = await chSelect<Record<string, string>>(
    `SELECT * FROM eventscale.remediation_requests FINAL WHERE id = {id:String} LIMIT 1`,
    { id }
  );
  if (!rows.length) throw new Error("Request not found");
  return rows[0];
}

async function save(row: Record<string, unknown>) {
  await chInsertRows("eventscale.remediation_requests", [row]);
}

export async function approveRemediation(id: string, actor: string) {
  const row = await load(id);
  if (row.status !== "pending") throw new Error("Only pending requests can be approved");
  if (row.requested_by === actor) throw new Error("A different user must approve this request");
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  await save({ ...row, status: "approved", approved_by: actor, dry_run: 0, updated_at: now });
}

export async function executeRemediation(id: string, actor: string) {
  const row = await load(id);
  if (row.status !== "approved") throw new Error("Request must be approved before execute");
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  let detail = row.detail || "";
  try {
    detail = await runCloudAction(row);
    // Notify an external remediation webhook (integration:webhook) if configured.
    const hookNote = await deliverWebhook(row, detail, actor);
    if (hookNote) detail += " | webhook: " + hookNote;
    await save({ ...row, status: "executed", detail, updated_at: now });
  } catch (err) {
    detail = String(err);
    await save({ ...row, status: "failed", detail, updated_at: now });
    throw err;
  }
  return detail;
}

// POST the executed remediation to the generic webhook integration (if any) so
// external runbooks/ChatOps can react. Never blocks the cloud action result.
async function deliverWebhook(row: Record<string, string>, result: string, actor: string): Promise<string> {
  try {
    const accounts = await import("@/lib/accounts").then((m) => m.listAccounts(false));
    const hook = accounts.find((a) => a.provider === "integration:webhook");
    const cfg = (hook?.config || {}) as { url?: string; secret?: string };
    if (!cfg.url) return "not configured";
    const { isSsrfSafeUrl } = await import("@/lib/ssrf");
    const safe = await isSsrfSafeUrl(cfg.url);
    if (!safe.ok) return "blocked (" + safe.reason + ")";
    const res = await fetch(cfg.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(cfg.secret ? { "X-Webhook-Secret": cfg.secret } : {}),
      },
      body: JSON.stringify({
        type: "remediation.executed",
        id: row.id,
        action: row.action,
        resourceId: row.resource_id,
        accountId: row.account_id,
        executedBy: actor,
        result,
        at: new Date().toISOString(),
      }),
      signal: AbortSignal.timeout(8000),
    });
    return res.ok ? "delivered (" + res.status + ")" : "failed (" + res.status + ")";
  } catch (err) {
    return "error (" + (err instanceof Error ? err.message : String(err)) + ")";
  }
}

async function runCloudAction(row: Record<string, string>): Promise<string> {
  const resourceId = row.resource_id;
  const action = (row.action || "").toLowerCase();
  if (!row.account_id) return "No account bound — recorded as policy-only execute.";
  const account = await getAccount(row.account_id, true);
  if (!account) return "Account missing — not executed against the cloud.";
  if (account.provider !== "aws" || !isAwsConfigured(account.config)) {
    return `No live ${account.provider} credentials; request marked executed without a cloud call.`;
  }
  if (!(action.includes("stop") || action === "stop") || !/^i-[0-9a-f]+$/i.test(resourceId)) {
    return "Action is not a stoppable EC2 instance; no cloud mutation performed.";
  }
  const { EC2Client, StopInstancesCommand } = await import("@aws-sdk/client-ec2");
  const client = new EC2Client({
    region: "us-east-1",
    credentials: {
      accessKeyId: String(account.config.accessKeyId),
      secretAccessKey: String(account.config.secretAccessKey),
      sessionToken: account.config.sessionToken ? String(account.config.sessionToken) : undefined,
    },
  });
  const out = await client.send(new StopInstancesCommand({ InstanceIds: [resourceId], DryRun: row.dry_run === "1" }));
  return `StopInstances ${resourceId} (dryRun=${row.dry_run === "1"}) → ` + JSON.stringify(out.StoppingInstances || []);
}
