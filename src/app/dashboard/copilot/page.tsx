"use client";

import React, { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Send, User, RefreshCw } from "lucide-react";
import { AwsServiceIcon } from "@/components/aws-service-icon";

interface Message {
  role: "user" | "assistant";
  content: string;
  time: string;
  citations?: Array<{ source: string; detail: string }>;
  engine?: "amazon-bedrock" | "local-finops-engine";
  model?: string | null;
  note?: string;
}

interface CopilotStatus {
  configured: boolean;
  provider: "aws-bedrock" | "local-finops-engine";
  model: string;
  region: string;
  awsAccount: string | null;
  awsAccountCount: number;
  hasAwsCredentials: boolean;
}

export default function CopilotPage() {
  const [prompt, setPrompt] = useState("");
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<CopilotStatus | null>(null);
  const [messages, setMessages] = useState<Message[]>([
    {
      role: "assistant",
      content:
        "Hello! I am your AWS AI FinOps Copilot. Ask me about your AWS spend, week-over-week changes, cost anomalies, budgets, or idle resources. I answer from your live cost ledger and use Amazon Bedrock when an AWS model is connected.",
      time: "",
    },
  ]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/copilot")
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!cancelled && json?.ok) setStatus(json as CopilotStatus);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const suggestions = [
    "Why did AWS spend change this week?",
    "What are our top cost drivers this month?",
    "Summarize active cost anomalies.",
    "Which budgets are at risk?",
    "Show idle or underutilized assets.",
  ];

  async function handleSend(queryText?: string) {
    const q = queryText || prompt;
    if (!q.trim()) return;

    const userMsg: Message = { role: "user", content: q, time: new Date().toLocaleTimeString() };
    setMessages((prev) => [...prev, userMsg]);
    if (!queryText) setPrompt("");
    setLoading(true);

    try {
      const res = await fetch("/api/copilot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: q }),
      });
      const json = await res.json();
      if (!res.ok || json.ok === false) throw new Error(json.error || "Copilot request failed");
      const botMsg: Message = {
        role: "assistant",
        content: json.answer || "I processed your request against the live cost ledger.",
        time: new Date().toLocaleTimeString(),
        citations: json.citations,
        engine: json.engine,
        model: json.model,
        note: json.note,
      };
      setMessages((prev) => [...prev, botMsg]);
      if (typeof json.configured === "boolean") {
        setStatus((prev) => ({
          configured: json.configured,
          provider: json.engine === "amazon-bedrock" ? "aws-bedrock" : "local-finops-engine",
          model: prev?.model || json.model || "Amazon Bedrock",
          region: json.region || prev?.region || "us-east-1",
          awsAccount: prev?.awsAccount ?? null,
          awsAccountCount: prev?.awsAccountCount ?? 0,
          hasAwsCredentials: prev?.hasAwsCredentials ?? json.configured,
        }));
      }
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content: err instanceof Error ? err.message : "Sorry, I encountered an error querying the FinOps intelligence engine.",
          time: new Date().toLocaleTimeString(),
        },
      ]);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-6 pb-12 max-w-4xl mx-auto">
      <div>
        <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
          <AwsServiceIcon service="Amazon Bedrock" size={28} /> AWS AI FinOps Copilot
        </h1>
        <p className="text-sm text-muted-foreground">
          Natural-language AWS cost analysis powered by Amazon Bedrock over your live Cost Explorer ledger, anomalies, budgets, and asset utilization.
        </p>
      </div>

      <Card className="flex flex-col h-[600px] shadow-lg">
        <CardHeader className="border-b bg-muted/30 pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base flex items-center gap-2">
              <AwsServiceIcon service="Amazon Bedrock" size={20} /> AWS FinOps Intelligence Assistant
            </CardTitle>
            {!status ? (
              <Badge variant="outline" className="gap-1 text-muted-foreground">
                <RefreshCw className="h-3 w-3 animate-spin" /> Checking AWS AI
              </Badge>
            ) : status.configured ? (
              <Badge
                variant="outline"
                className="gap-1 border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400"
                title={`Amazon Bedrock · ${status.model} · ${status.region}${status.awsAccount ? ` · ${status.awsAccount}` : ""}`}
              >
                <AwsServiceIcon service="Amazon Bedrock" size={13} /> Amazon Bedrock ready
              </Badge>
            ) : (
              <Badge
                variant="outline"
                className="gap-1"
                title="Connect an AWS account with bedrock:InvokeModel access to enable LLM answers. Live data analysis still works locally."
              >
                <AwsServiceIcon service="Amazon Bedrock" size={13} /> Local FinOps engine
              </Badge>
            )}
          </div>
          <CardDescription className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
            <span>Live ledger: ClickHouse</span>
            <span>·</span>
            <span>AI: {status?.configured ? `Amazon Bedrock (${status.model})` : "Local deterministic FinOps analysis"}</span>
            {status?.awsAccount ? (
              <>
                <span>·</span>
                <span>AWS account: {status.awsAccount}</span>
              </>
            ) : null}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex-1 overflow-y-auto p-4 space-y-4">
          {messages.map((m, i) => (
            <div key={i} className={`flex items-start gap-3 ${m.role === "user" ? "justify-end" : "justify-start"}`}>
              {m.role === "assistant" && (
                <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center text-primary shrink-0">
                  <AwsServiceIcon service="Amazon Bedrock" size={19} />
                </div>
              )}
              <div className={`rounded-lg px-4 py-3 max-w-lg text-sm shadow-sm ${m.role === "user" ? "bg-primary text-primary-foreground" : "bg-muted text-foreground"}`}>
                <p className="whitespace-pre-wrap leading-relaxed">{m.content}</p>
                {m.note ? <p className="mt-2 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-700 dark:text-amber-400">{m.note}</p> : null}
                {m.citations?.length ? (
                  <p className="mt-1 text-[10px] opacity-80" title={m.citations.map((c) => `${c.source}: ${c.detail}`).join("\n")}>
                    Sources: {Array.from(new Set(m.citations.map((c) => c.source))).join(", ")}
                  </p>
                ) : null}
                <span className={`text-[10px] mt-1 block opacity-70 ${m.role === "user" ? "text-right text-primary-foreground/80" : "text-muted-foreground"}`}>
                  {m.engine ? `${m.engine === "amazon-bedrock" ? "Amazon Bedrock" : "Local FinOps engine"}${m.time ? " · " : ""}` : ""}
                  {m.time}
                </span>
              </div>
              {m.role === "user" && (
                <div className="h-8 w-8 rounded-full bg-muted flex items-center justify-center text-foreground shrink-0">
                  <User className="h-4 w-4" />
                </div>
              )}
            </div>
          ))}
          {loading && (
            <div className="flex items-center gap-2 text-muted-foreground text-xs italic">
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              AWS AI FinOps Copilot is analyzing your cost ledgers{status?.configured ? " with Amazon Bedrock" : ""}...
            </div>
          )}
        </CardContent>
        <div className="p-3 border-t bg-muted/20 space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {suggestions.map((s, i) => (
              <button
                key={i}
                onClick={() => handleSend(s)}
                className="text-xs bg-background border rounded-full px-3 py-1 text-muted-foreground hover:text-foreground hover:border-primary transition-colors cursor-pointer"
              >
                {s}
              </button>
            ))}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSend();
            }}
            className="flex gap-2"
          >
            <Input
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Ask about AWS spend, anomalies, budgets, or idle resources..."
              disabled={loading}
              className="flex-1"
            />
            <Button type="submit" disabled={loading || !prompt.trim()} className="gap-2">
              <Send className="h-4 w-4" /> Send
            </Button>
          </form>
        </div>
      </Card>
    </div>
  );
}
