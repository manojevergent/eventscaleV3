"use client";

import React, { useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Sparkles, Send, Bot, User, RefreshCw } from "lucide-react";

interface Message {
  role: "user" | "assistant";
  content: string;
  time: string;
  citations?: Array<{ source: string; detail: string }>;
}

export default function CopilotPage() {
  const [prompt, setPrompt] = useState("");
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState<Message[]>([
    {
      role: "assistant",
      content: "Hello! I am your EventScale AI FinOps Copilot. Ask me anything about your cloud spend, cost spikes, idle waste, or infrastructure anomalies.",
      time: new Date().toLocaleTimeString(),
    },
  ]);

  const suggestions = [
    "Why did our cloud spend spike this week?",
    "Show me all unattached disks or idle waste.",
    "What are our top cost drivers right now?",
    "Summarize active cost anomalies.",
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
      const botMsg: Message = {
        role: "assistant",
        content: json.answer || "I processed your request against ClickHouse metrics.",
        time: new Date().toLocaleTimeString(),
        citations: json.citations,
      };
      setMessages((prev) => [...prev, botMsg]);
    } catch {
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: "Sorry, I encountered an error querying the intelligence engine.", time: new Date().toLocaleTimeString() },
      ]);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-6 pb-12 max-w-4xl mx-auto">
      <div>
        <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
          <Sparkles className="h-6 w-6 text-primary" /> AI FinOps Copilot
        </h1>
        <p className="text-sm text-muted-foreground">Natural language querying for your cloud economics, traces, and cost ledgers.</p>
      </div>

      <Card className="flex flex-col h-[600px] shadow-lg">
        <CardHeader className="border-b bg-muted/30 pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="text-base flex items-center gap-2">
              <Bot className="h-5 w-5 text-primary" /> EventScale Intelligence Assistant
            </CardTitle>
            <Badge variant="outline" className="bg-emerald-500/10 text-emerald-600 border-emerald-500/20">
              ClickHouse Connected
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="flex-1 overflow-y-auto p-4 space-y-4">
          {messages.map((m, i) => (
            <div key={i} className={`flex items-start gap-3 ${m.role === "user" ? "justify-end" : "justify-start"}`}>
              {m.role === "assistant" && (
                <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center text-primary shrink-0">
                  <Bot className="h-4 w-4" />
                </div>
              )}
              <div className={`rounded-lg px-4 py-3 max-w-lg text-sm shadow-sm ${m.role === "user" ? "bg-primary text-primary-foreground" : "bg-muted text-foreground"}`}>
                <p className="leading-relaxed">{m.content}</p>
                {m.citations?.length ? (
                  <p className="mt-1 text-[10px] opacity-80">Sources: {m.citations.map((c) => c.source).join(", ")}</p>
                ) : null}
                <span className={`text-[10px] mt-1 block opacity-70 ${m.role === "user" ? "text-right text-primary-foreground/80" : "text-muted-foreground"}`}>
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
              <RefreshCw className="h-3.5 w-3.5 animate-spin" /> Copilot is analyzing ClickHouse ledgers...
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
              placeholder="Ask anything about your cloud spend or architecture..."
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
