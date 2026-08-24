"use client";

import { Suspense, useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

function ResetForm() {
  const params = useSearchParams();
  const router = useRouter();
  const token = params.get("token") || "";
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [msg, setMsg] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const body = token ? { token, password } : { name };
    const res = await fetch("/api/password-reset", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json();
    if (!json.ok) {
      setMsg(json.error || "Failed");
      return;
    }
    if (token) router.push("/login");
    else setMsg("If that user exists and has an email label, a reset link was sent.");
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-6">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-xl border bg-card p-6">
        <h1 className="text-lg font-semibold">{token ? "Set a new password" : "Reset password"}</h1>
        {token ? (
          <div className="space-y-1.5">
            <Label>New password</Label>
            <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={8} required />
          </div>
        ) : (
          <div className="space-y-1.5">
            <Label>Username</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} required />
          </div>
        )}
        {msg ? <p className="text-sm text-muted-foreground">{msg}</p> : null}
        <Button type="submit" className="w-full">{token ? "Update password" : "Send reset link"}</Button>
      </form>
    </div>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={null}>
      <ResetForm />
    </Suspense>
  );
}
