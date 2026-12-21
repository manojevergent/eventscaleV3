"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { DashboardNav } from "@/components/dashboard-nav";
import { MobileNav } from "@/components/mobile-nav";
import { SignOutButton } from "@/components/sign-out-button";
import { UserBadge } from "@/components/user-badge";
import { AccountSelect } from "@/components/account-select";
import { ThemeToggle } from "@/components/theme-toggle";
import { CommandPalette } from "@/components/command-palette";
import { cn } from "@/lib/utils";

const STORAGE_KEY = "es:sidebar-collapsed";

export function AppShell({ children }: { children: React.ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    try {
      if (localStorage.getItem(STORAGE_KEY) === "1") setCollapsed(true);
    } catch {}
  }, []);

  function toggle() {
    setCollapsed((c) => {
      const next = !c;
      try {
        localStorage.setItem(STORAGE_KEY, next ? "1" : "0");
      } catch {}
      return next;
    });
  }

  return (
    <div className="app-bg min-h-screen">
      <div className="flex">
        <aside
          className={cn(
            "fixed inset-y-0 left-0 z-30 hidden flex-col border-r bg-card/80 backdrop-blur transition-[width] duration-200 md:flex",
            collapsed ? "w-14" : "w-60"
          )}
        >
          <div className="flex h-16 items-center border-b px-2">
            <Link
              href="/dashboard/overview"
              className={cn("flex items-center gap-2.5", collapsed ? "mx-auto" : "flex-1 px-1")}
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary text-sm font-bold text-primary-foreground">
                ES
              </span>
              {!collapsed ? (
                <span className="truncate text-[15px] font-semibold tracking-tight">EventScale</span>
              ) : null}
            </Link>
            {!collapsed ? (
              <button
                onClick={toggle}
                title="Collapse sidebar"
                className="cursor-pointer rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <PanelLeftClose className="h-4 w-4" />
              </button>
            ) : null}
          </div>

          <div className="flex-1 overflow-y-auto">
            <DashboardNav collapsed={collapsed} />
          </div>

          <div className="border-t p-2">
            {collapsed ? (
              <button
                onClick={toggle}
                title="Expand sidebar"
                className="mx-auto flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <PanelLeftOpen className="h-4 w-4" />
              </button>
            ) : (
              <div className="flex items-center justify-between px-1">
                <p className="truncate text-[11px] text-muted-foreground" title={`Evergent Technologies | ${process.env.NEXT_PUBLIC_COMMIT_SHA || "dev"}`}>
                  Evergent Technologies{" "}
                  <span className="text-muted-foreground/50">|</span>{" "}
                  <span className="font-mono">{process.env.NEXT_PUBLIC_COMMIT_SHA || "dev"}</span>
                </p>
              </div>
            )}
          </div>
        </aside>

        <div className={cn("flex min-h-screen w-full flex-col transition-[padding] duration-200", collapsed ? "md:pl-14" : "md:pl-60")}>
          <MobileNav />

          <header className="sticky top-0 z-30 border-b bg-background/80 backdrop-blur">
            <div className="flex h-16 items-center justify-between gap-4 px-4 lg:px-6">
              <div className="flex items-center gap-2">
                <button
                  onClick={toggle}
                  title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                  className="hidden cursor-pointer rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground md:flex"
                >
                  {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
                </button>
                <div className="md:hidden">
                  <Link href="/dashboard/overview" className="flex items-center gap-2">
                    <span className="flex h-8 w-8 items-center justify-center rounded-md bg-primary text-sm font-bold text-primary-foreground">
                      ES
                    </span>
                    <span className="text-base font-semibold">EventScale</span>
                  </Link>
                </div>
                <div className="hidden text-sm text-muted-foreground md:block">
                  Cloud cost &amp; traffic intelligence
                </div>
              </div>
              <div className="flex items-center gap-3">
                <ThemeToggle />
                <AccountSelect />
                <UserBadge />
                <SignOutButton />
              </div>
            </div>
          </header>

          <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 lg:px-6">
            <div key={pathname} className="animate-fade-in-up">
              {children}
            </div>
          </main>

          <CommandPalette />

          <footer className="border-t px-6 py-4 text-xs text-muted-foreground/70">
            EventScale Intelligence Platform — live data only. Connect real AWS /
            GCP / New Relic credentials in Settings.
          </footer>
        </div>
      </div>
    </div>
  );
}
