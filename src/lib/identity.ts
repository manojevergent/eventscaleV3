import { randomBytes } from "crypto";
import { chInsertRows, chSelect } from "@/lib/clickhouse";
import { ensureSchema } from "@/lib/schema";
import { createUser, findUserByName } from "@/lib/users";
import { sendEmail } from "@/lib/email";

function token(): string {
  return randomBytes(24).toString("hex");
}

function nowSql() {
  return new Date().toISOString().slice(0, 19).replace("T", " ");
}

export async function createInvite(input: { email: string; role: string; invitedBy: string; origin: string }) {
  await ensureSchema();
  const t = token();
  const expires = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 19).replace("T", " ");
  await chInsertRows("eventscale.invites", [
    { token: t, email: input.email, role: input.role, invited_by: input.invitedBy, expires_at: expires, accepted_at: null, created_at: nowSql() },
  ]);
  const url = input.origin.replace(/\/$/, "") + "/invite/" + t;
  await sendEmail({
    to: input.email,
    subject: "You are invited to EventScale",
    body: `You were invited as ${input.role}. Accept: ${url}\nThis link expires in 7 days.`,
  });
  return { token: t, url };
}

export async function acceptInvite(input: { token: string; name: string; password: string }) {
  await ensureSchema();
  const rows = await chSelect<{ email: string; role: string; expires_at: string; accepted_at: string | null }>(
    `SELECT email, role, expires_at, accepted_at FROM eventscale.invites FINAL WHERE token = {token:String} LIMIT 1`,
    { token: input.token }
  );
  if (!rows.length) throw new Error("Invite not found");
  if (rows[0].accepted_at) throw new Error("Invite already used");
  if (new Date(rows[0].expires_at).getTime() < Date.now()) throw new Error("Invite expired");
  if (await findUserByName(input.name)) throw new Error("Username already exists");
  const user = await createUser({ name: input.name, password: input.password, role: rows[0].role, label: rows[0].email });
  await chInsertRows("eventscale.invites", [
    {
      token: input.token,
      email: rows[0].email,
      role: rows[0].role,
      invited_by: "",
      expires_at: rows[0].expires_at,
      accepted_at: nowSql(),
      created_at: nowSql(),
    },
  ]);
  return user;
}

export async function requestPasswordReset(name: string, origin: string) {
  await ensureSchema();
  const user = await findUserByName(name);
  if (!user) return;
  const t = token();
  const expires = new Date(Date.now() + 2 * 3600000).toISOString().slice(0, 19).replace("T", " ");
  await chInsertRows("eventscale.password_resets", [
    { token: t, user_name: name, expires_at: expires, used_at: null, created_at: nowSql() },
  ]);
  const to = user.label && user.label.includes("@") ? user.label : "";
  if (to) {
    await sendEmail({
      to,
      subject: "EventScale password reset",
      body: `Reset your password: ${origin.replace(/\/$/, "")}/reset-password?token=${t}\nExpires in 2 hours.`,
    });
  }
}

export async function completePasswordReset(tokenValue: string, password: string) {
  await ensureSchema();
  const rows = await chSelect<{ user_name: string; expires_at: string; used_at: string | null }>(
    `SELECT user_name, expires_at, used_at FROM eventscale.password_resets FINAL WHERE token = {token:String} LIMIT 1`,
    { token: tokenValue }
  );
  if (!rows.length || rows[0].used_at) throw new Error("Reset link is invalid");
  if (new Date(rows[0].expires_at).getTime() < Date.now()) throw new Error("Reset link expired");
  const user = await findUserByName(rows[0].user_name);
  if (!user) throw new Error("User not found");
  const { updatePassword } = await import("@/lib/users");
  await updatePassword(user.id, password);
  await chInsertRows("eventscale.password_resets", [
    { token: tokenValue, user_name: rows[0].user_name, expires_at: rows[0].expires_at, used_at: nowSql(), created_at: nowSql() },
  ]);
}
