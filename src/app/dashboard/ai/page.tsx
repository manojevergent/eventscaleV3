"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Bot,
  Check,
  Cpu,
  Eye,
  EyeOff,
  Key,
  Loader2,
  Pencil,
  Plug,
  Plus,
  Send,
  Trash2,
  User,
  X,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { SetTitle } from "@/components/set-title";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

interface LlmAccount {
  id: string;
  name: string;
  config: {
    baseUrl?: string;
    apiKey?: string;
    model?: string;
    temperature?: number;
    maxTokens?: number;
  };
  enabled: boolean;
  status: string;
  lastSyncAt: string | null;
  createdAt: string;
}

interface ChatMsg {
  role: "user" | "assistant";
  content: string;
}

const PROVIDER_PRESETS: Array<{ label: string; baseUrl: string; model: string }> = [
  { label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { label: "Azure OpenAI", baseUrl: "https://<your-resource>.openai.azure.com/openai/deployments/<deployment>", model: "gpt-4o-mini" },
  { label: "Anthropic (gateway)", baseUrl: "https://api.anthropic.com/v1", model: "claude-sonnet-4-20250514" },
  { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
  { label: "Ollama (local)", baseUrl: "http://localhost:11434/v1", model: "llama3.1" },
  { label: "vLLM (local)", baseUrl: "http://localhost:8000/v1", model: "meta-llama/Llama-3.1-8B-Instruct" },
  { label: "LiteLLM proxy", baseUrl: "http://localhost:4000/v1", model: "gpt-4o-mini" },
];

const EMPTY_FORM = {
  id: "",
  name: "",
  baseUrl: "",
  apiKey: "",
  model: "",
  temperature: "0.3",
  maxTokens: "1024",
};

export default function AiIntegrationsPage() {
  const [accounts, setAccounts] = useState<LlmAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [form, setForm] = useState({ ...EMPTY_FORM });
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [showKey, setShowKey] = useState(false);

  // Chat state
  const [activeAccountId, setActiveAccountId] = useState("");
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [chatting, setChatting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/llm");
      const json = await res.json();
      setAccounts(json.accounts || []);
      setActiveAccountId((prev) => prev || json.accounts?.[0]?.id || "");
    } catch {
      toast.error("Failed to load LLM integrations");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  function openNew() {
    setForm({ ...EMPTY_FORM });
    setShowKey(false);
    setDialogOpen(true);
  }

  function openEdit(acc: LlmAccount) {
    setForm({
      id: acc.id,
      name: acc.name,
      baseUrl: acc.config.baseUrl || "",
      apiKey: acc.config.apiKey || "",
      model: acc.config.model || "",
      temperature: String(acc.config.temperature ?? 0.3),
      maxTokens: String(acc.config.maxTokens ?? 1024),
    });
    setShowKey(false);
    setDialogOpen(true);
  }

  function applyPreset(preset: (typeof PROVIDER_PRESETS)[number]) {
    setForm((f) => ({ ...f, baseUrl: preset.baseUrl, model: preset.model }));
  }

  async function save() {
    if (!form.name.trim() || !form.baseUrl.trim() || !form.model.trim()) {
      toast.error("Name, Base URL and Model are required");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/llm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          op: "save",
          id: form.id || undefined,
          name: form.name.trim(),
          config: {
            baseUrl: form.baseUrl.trim(),
            apiKey: form.apiKey.trim(),
            model: form.model.trim(),
            temperature: Number(form.temperature) || 0.3,
            maxTokens: Number(form.maxTokens) || 1024,
          },
        }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Save failed");
      if (json.test?.ok) {
        toast.success(`Connected to ${form.model}`, { description: "Test ping succeeded." });
      } else if (json.test && !json.test.ok) {
        toast.warning("Saved, but connection test failed", { description: json.test.error || "Check endpoint / key / model." });
      }
      setDialogOpen(false);
      await load();
      if (!form.id && json.account?.id) setActiveAccountId(json.account.id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }

  async function testConnection(id: string) {
    setTestingId(id);
    try {
      const res = await fetch("/api/llm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op: "test", id }),
      });
      const json = await res.json();
      if (json.ok) toast.success("Connection OK", { description: `Model responded: ${json.model || "ok"}` });
      else toast.error("Connection failed", { description: json.error || "Unknown error" });
      await load();
    } catch {
      toast.error("Connection test failed");
    } finally {
      setTestingId(null);
    }
  }

  async function remove(id: string, name: string) {
    if (!confirm(`Delete LLM integration "${name}"?`)) return;
    try {
      const res = await fetch(`/api/llm?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error);
      toast.success(`Deleted "${name}"`);
      if (activeAccountId === id) setActiveAccountId("");
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Delete failed");
    }
  }

  async function sendChat() {
    const prompt = chatInput.trim();
    if (!prompt || chatting) return;
    if (!activeAccountId) {
      toast.error("Add and select an LLM integration first");
      return;
    }
    setChatInput("");
    setMessages((prev) => [...prev, { role: "user", content: prompt }]);
    setChatting(true);
    try {
      const res = await fetch("/api/llm/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt, accountId: activeAccountId, history: messages.slice(-8) }),
      });
      const json = await res.json();
      if (json.ok) {
        setMessages((prev) => [...prev, { role: "assistant", content: json.answer }]);
      } else {
        setMessages((prev) => [...prev, { role: "assistant", content: "⚠️ " + (json.error || "LLM request failed") }]);
      }
    } catch {
      setMessages((prev) => [...prev, { role: "assistant", content: "⚠️ Network error contacting the LLM endpoint." }]);
    } finally {
      setChatting(false);
    }
  }

  const activeAccount = accounts.find((a) => a.id === activeAccountId);

  return (
    <div className="space-y-6">
      <SetTitle title="AI Integrations" />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">AI Integrations</h1>
          <p className="text-sm text-muted-foreground">
            Connect your own LLM (OpenAI, Azure, Anthropic, OpenRouter, Ollama, vLLM or any OpenAI-compatible gateway).
            Keys are encrypted at rest. The chat is grounded with live ClickHouse cost data.
          </p>
        </div>
        <Button onClick={openNew} className="gap-1.5">
          <Plus className="h-4 w-4" /> Add LLM Integration
        </Button>
      </div>

      {/* Integrations list */}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {loading ? (
          <Card className="md:col-span-2 xl:col-span-3">
            <CardContent className="flex items-center justify-center py-12 text-sm text-muted-foreground">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading integrations…
            </CardContent>
          </Card>
        ) : accounts.length === 0 ? (
          <Card className="md:col-span-2 xl:col-span-3 border-dashed">
            <CardContent className="flex flex-col items-center gap-2 py-12 text-center">
              <Plug className="h-8 w-8 text-muted-foreground/40" />
              <p className="text-sm font-semibold">No LLM integrations yet</p>
              <p className="max-w-md text-xs text-muted-foreground">
                Add your own OpenAI-compatible endpoint to enable AI analysis over your live cost data.
                Nothing is sent anywhere until you configure a provider.
              </p>
              <Button size="sm" onClick={openNew} className="mt-2 gap-1.5">
                <Plus className="h-3.5 w-3.5" /> Add your first LLM
              </Button>
            </CardContent>
          </Card>
        ) : (
          accounts.map((acc) => (
            <Card
              key={acc.id}
              className={cn(
                "transition-all",
                activeAccountId === acc.id ? "border-primary/50 ring-1 ring-primary/20" : ""
              )}
            >
              <CardHeader className="pb-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-violet-500/10 text-violet-600">
                      <Cpu className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                      <CardTitle className="truncate text-sm">{acc.name}</CardTitle>
                      <CardDescription className="truncate text-[11px] font-mono">
                        {acc.config.model}
                      </CardDescription>
                    </div>
                  </div>
                  <Badge
                    variant={acc.status === "connected" ? "default" : acc.status === "error" ? "destructive" : "secondary"}
                    className="text-[10px] shrink-0"
                  >
                    {acc.status}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-2.5">
                <p className="truncate text-[11px] font-mono text-muted-foreground" title={acc.config.baseUrl}>
                  {acc.config.baseUrl}
                </p>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="sm"
                    variant={activeAccountId === acc.id ? "default" : "outline"}
                    onClick={() => setActiveAccountId(acc.id)}
                    className="h-7 text-[11px] gap-1"
                  >
                    {activeAccountId === acc.id ? <Check className="h-3 w-3" /> : null}
                    {activeAccountId === acc.id ? "Active for chat" : "Use for chat"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => testConnection(acc.id)}
                    disabled={testingId === acc.id}
                    className="h-7 text-[11px] gap-1"
                  >
                    {testingId === acc.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Zap className="h-3 w-3" />}
                    Test
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => openEdit(acc)} className="h-7 w-7 p-0" title="Edit">
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => remove(acc.id, acc.name)}
                    className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                    title="Delete"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))
        )}
      </div>

      {/* Chat playground */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Bot className="h-4 w-4 text-primary" /> Chat with your LLM about your cloud spend
          </CardTitle>
          <CardDescription className="text-xs">
            {activeAccount
              ? `Grounded with live ClickHouse data via ${activeAccount.name} (${activeAccount.config.model}).`
              : "Add an LLM integration above and set it active to start chatting."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="h-[380px] space-y-3 overflow-y-auto rounded-lg border bg-muted/10 p-3">
            {messages.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
                <Bot className="h-8 w-8 text-muted-foreground/30" />
                <p className="text-xs text-muted-foreground">
                  Try: “Which services drove the most spend last week and why?”
                </p>
              </div>
            ) : (
              messages.map((m, i) => (
                <div key={i} className={cn("flex gap-2", m.role === "user" ? "justify-end" : "justify-start")}>
                  {m.role === "assistant" ? (
                    <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                      <Bot className="h-3.5 w-3.5" />
                    </span>
                  ) : null}
                  <div
                    className={cn(
                      "max-w-[78%] whitespace-pre-wrap rounded-xl px-3 py-2 text-xs leading-relaxed",
                      m.role === "user"
                        ? "bg-primary text-primary-foreground"
                        : "border bg-background text-foreground"
                    )}
                  >
                    {m.content}
                  </div>
                  {m.role === "user" ? (
                    <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                      <User className="h-3.5 w-3.5" />
                    </span>
                  ) : null}
                </div>
              ))
            )}
            {chatting ? (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Asking {activeAccount?.config.model}…
              </div>
            ) : null}
          </div>

          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              sendChat();
            }}
          >
            <Input
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder={activeAccount ? "Ask about spend, anomalies, customers…" : "Configure an LLM integration first"}
              disabled={!activeAccountId || chatting}
              className="text-sm"
            />
            <Button type="submit" disabled={!activeAccountId || chatting || !chatInput.trim()} className="gap-1.5">
              <Send className="h-3.5 w-3.5" /> Send
            </Button>
            {messages.length > 0 ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setMessages([])}
                className="h-9 w-9 p-0 text-muted-foreground"
                title="Clear conversation"
              >
                <X className="h-4 w-4" />
              </Button>
            ) : null}
          </form>
        </CardContent>
      </Card>

      {/* Add / Edit dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <Key className="h-4 w-4 text-primary" />
              {form.id ? "Edit LLM Integration" : "Add LLM Integration"}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Any OpenAI-compatible <span className="font-mono">/chat/completions</span> endpoint works. The API key is
              encrypted before storage.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3.5">
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Quick presets</Label>
              <div className="flex flex-wrap gap-1.5">
                {PROVIDER_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => applyPreset(p)}
                    className="cursor-pointer rounded-md border bg-muted/40 px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="llm-name" className="text-xs font-semibold">Display name *</Label>
              <Input
                id="llm-name"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="e.g. OpenAI Production"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="llm-url" className="text-xs font-semibold">Base URL *</Label>
              <Input
                id="llm-url"
                value={form.baseUrl}
                onChange={(e) => setForm((f) => ({ ...f, baseUrl: e.target.value }))}
                placeholder="https://api.openai.com/v1"
                className="font-mono text-xs"
              />
              <p className="text-[11px] text-muted-foreground">
                <span className="font-mono">/chat/completions</span> is appended automatically if missing.
              </p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="llm-key" className="text-xs font-semibold">API Key</Label>
              <div className="relative">
                <Input
                  id="llm-key"
                  type={showKey ? "text" : "password"}
                  value={form.apiKey}
                  onChange={(e) => setForm((f) => ({ ...f, apiKey: e.target.value }))}
                  placeholder={form.id ? "Leave blank / masked to keep existing key" : "sk-…"}
                  className="pr-9 font-mono text-xs"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((s) => !s)}
                  className="absolute right-2 top-2.5 text-muted-foreground hover:text-foreground"
                >
                  {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
              <p className="text-[11px] text-muted-foreground">Omit for local endpoints (Ollama / vLLM) that need no auth.</p>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <div className="space-y-1.5">
                <Label htmlFor="llm-model" className="text-xs font-semibold">Model *</Label>
                <Input
                  id="llm-model"
                  value={form.model}
                  onChange={(e) => setForm((f) => ({ ...f, model: e.target.value }))}
                  placeholder="gpt-4o-mini"
                  className="font-mono text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="llm-temp" className="text-xs font-semibold">Temp</Label>
                <Input
                  id="llm-temp"
                  type="number"
                  step="0.1"
                  min="0"
                  max="2"
                  value={form.temperature}
                  onChange={(e) => setForm((f) => ({ ...f, temperature: e.target.value }))}
                  className="font-mono text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="llm-tokens" className="text-xs font-semibold">Max tokens</Label>
                <Input
                  id="llm-tokens"
                  type="number"
                  min="64"
                  value={form.maxTokens}
                  onChange={(e) => setForm((f) => ({ ...f, maxTokens: e.target.value }))}
                  className="font-mono text-xs"
                />
              </div>
            </div>
          </div>

          <DialogFooter className="gap-2 pt-2">
            <Button variant="outline" size="sm" onClick={() => setDialogOpen(false)} className="h-8 text-xs">
              Cancel
            </Button>
            <Button size="sm" onClick={save} disabled={saving} className="h-8 text-xs font-semibold gap-1.5">
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              {saving ? "Saving & testing…" : "Save & Test Connection"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
