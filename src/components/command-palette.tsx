"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Bell,
  CalendarRange,
  Cloud,
  LayoutDashboard,
  Landmark,
  Receipt,
  Search,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";

interface PaletteItem {
  id: string;
  title: string;
  sub?: string;
  href: string;
}

interface PaletteGroup {
  key: string;
  label: string;
  icon: LucideIcon;
  items: PaletteItem[];
}

interface SearchIndex {
  pages: Array<{ name: string; href: string }>;
  assets: Array<{ name: string; provider: string; service: string; region: string; est_monthly_cost: number }>;
  events: Array<{ event_id: string; source: string; event_type: string; customer_name: string; started_at: string; predicted_cost: number }>;
  rules: Array<{ id: string; name: string; metric: string; severity: string; enabled: number }>;
  budgets: Array<{ id: string; name: string; scope: string; team: string; amount: number }>;
  invoices: Array<{ id: string; customer_name: string; period: string; status: string; total: number }>;
}

function fmtMoney(v: number | null | undefined): string {
  if (v == null) return "";
  const n = Number(v);
  if (Math.abs(n) >= 1e6) return "$" + (n / 1e6).toFixed(1) + "M";
  if (Math.abs(n) >= 1e3) return "$" + Math.round(n / 1e3) + "k";
  return "$" + Math.round(n);
}

export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState<SearchIndex | null>(null);
  const [selected, setSelected] = useState(0);
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, []);

  useEffect(() => {
    if (!open) return;
    if (!index) {
      fetch("/api/search-index")
        .then((r) => r.json())
        .then((json) => setIndex(json))
        .catch(() => setIndex({ pages: [], assets: [], events: [], rules: [], budgets: [], invoices: [] }));
    }
    setQuery("");
    setSelected(0);
    setTimeout(() => inputRef.current?.focus(), 30);
  }, [open, index]);

  const groups = useMemo<PaletteGroup[]>(() => {
    if (!index) return [];
    const q = query.trim().toLowerCase();
    const match = (s: string) => !q || s.toLowerCase().includes(q);
    return [
      {
        key: "pages",
        label: "Pages",
        icon: LayoutDashboard,
        items: index.pages.filter((p) => match(p.name)).map((p) => ({ id: p.href, title: p.name, href: p.href })),
      },
      {
        key: "assets",
        label: "Assets",
        icon: Cloud,
        items: index.assets
          .filter((a) => match(a.name) || match(a.service) || match(a.region))
          .map((a, i) => ({
            id: "a-" + i + "-" + a.name,
            title: a.name,
            sub: [a.provider, a.service, a.region].filter(Boolean).join(" · ") + " · " + fmtMoney(a.est_monthly_cost) + "/mo",
            href: "/dashboard/infrastructure",
          })),
      },
      {
        key: "events",
        label: "Events",
        icon: CalendarRange,
        items: index.events
          .filter((e) => match(e.customer_name) || match(e.event_type) || match(e.source))
          .map((e) => ({
            id: "e-" + e.event_id,
            title: (e.customer_name || "Unknown") + " — " + (e.event_type || e.source),
            sub: (e.source || "") + " · " + (e.started_at || "").slice(0, 10),
            href: "/dashboard/events",
          })),
      },
      {
        key: "rules",
        label: "Alert rules",
        icon: Bell,
        items: index.rules
          .filter((r) => match(r.name) || match(r.metric))
          .map((r) => ({
            id: "r-" + r.id,
            title: r.name,
            sub: r.metric + " · " + r.severity + (r.enabled ? "" : " · disabled"),
            href: "/dashboard/alerts",
          })),
      },
      {
        key: "budgets",
        label: "Budgets",
        icon: Landmark,
        items: index.budgets
          .filter((b) => match(b.name) || match(b.team))
          .map((b) => ({
            id: "b-" + b.id,
            title: b.name,
            sub: (b.team || b.scope || "") + " · " + fmtMoney(b.amount),
            href: "/dashboard/budgets",
          })),
      },
      {
        key: "invoices",
        label: "Invoices",
        icon: Receipt,
        items: index.invoices
          .filter((i) => match(i.customer_name) || match(i.status) || match(i.period))
          .map((i) => ({
            id: "i-" + i.id,
            title: i.customer_name,
            sub: i.period + " · " + i.status + " · " + fmtMoney(i.total),
            href: "/dashboard/invoices",
          })),
      },
    ].filter((g) => g.items.length > 0);
  }, [index, query]);

  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups]);

  const close = useCallback(() => setOpen(false), []);

  const go = useCallback(
    (href: string) => {
      close();
      router.push(href);
    },
    [close, router]
  );

  useEffect(() => {
    setSelected((s) => Math.max(0, Math.min(flat.length - 1, s)));
  }, [flat.length]);

  useEffect(() => {
    const el = listRef.current?.querySelector(`[data-idx="${selected}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  if (!open) return null;

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelected((s) => Math.min(flat.length - 1, s + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelected((s) => Math.max(0, s - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const item = flat[selected];
      if (item) go(item.href);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-background/60 p-4 pt-[12vh] backdrop-blur-sm" onMouseDown={close}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search"
        className="animate-fade-in-up w-full max-w-xl overflow-hidden border bg-card shadow-xl"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <div className="flex items-center gap-2.5 border-b px-4">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelected(0);
            }}
            placeholder="Search pages, assets, events, alerts…"
            className="h-12 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
          <kbd className="rounded border px-1.5 py-0.5 text-[10px] text-muted-foreground">esc</kbd>
        </div>
        <div ref={listRef} className="max-h-[46vh] overflow-y-auto p-2">
          {groups.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">No results for “{query}”</p>
          ) : (
            groups.map((g) => (
              <div key={g.key} className="mb-1">
                <div className="flex items-center gap-1.5 px-2 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  <g.icon className="h-3 w-3" />
                  {g.label}
                </div>
                {g.items.map((item) => {
                  const idx = flat.findIndex((f) => f.id === item.id && f.title === item.title);
                  return (
                    <button
                      key={item.id}
                      data-idx={idx}
                      onClick={() => go(item.href)}
                      onMouseEnter={() => setSelected(idx)}
                      className={cn(
                        "flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-sm transition-colors",
                        idx === selected ? "bg-primary/10 text-foreground" : "text-muted-foreground"
                      )}
                    >
                      <span className="truncate font-medium">{item.title}</span>
                      {item.sub ? <span className="ml-auto hidden truncate pl-3 text-xs text-muted-foreground sm:block">{item.sub}</span> : null}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
        <div className="flex items-center gap-3 border-t px-4 py-2 text-[10px] text-muted-foreground">
          <span className="flex items-center gap-1">
            <kbd className="rounded border px-1">↑</kbd>
            <kbd className="rounded border px-1">↓</kbd> navigate
          </span>
          <span className="flex items-center gap-1">
            <kbd className="rounded border px-1">↵</kbd> open
          </span>
        </div>
      </div>
    </div>
  );
}
