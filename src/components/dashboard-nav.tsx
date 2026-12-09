"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  CalendarClock,
  CalendarRange,
  ChartSpline,
  Cloud,
  CreditCard,
  DollarSign,
  FileText,
  Gauge,
  Landmark,
  LayoutDashboard,
  Lightbulb,
  LineChart,
  Plug,
  Radar,
  Receipt,
  Repeat,
  Scale,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Wallet,
  Waypoints,
  Wrench,
  Bell,
  Percent,
  Users,
  BarChart3,
} from "lucide-react";
import { cn } from "@/lib/utils";

const sections = [
  {
    label: "Analytics",
    items: [
      { name: "Overview", href: "/dashboard/overview", icon: LayoutDashboard },
      { name: "Cost & Spend", href: "/dashboard/cost", icon: DollarSign },
      { name: "Cost Intelligence", href: "/dashboard/cost-insights", icon: Radar },
      { name: "Daily Cost", href: "/dashboard/daily-cost", icon: BarChart3 },
      { name: "Management Report", href: "/dashboard/management-report", icon: FileText },
      { name: "Trends", href: "/dashboard/trends", icon: ChartSpline },
      { name: "Unit Economics", href: "/dashboard/unit-economics", icon: LineChart },
    ],
  },
  {
    label: "Infrastructure",
    items: [
      { name: "Assets", href: "/dashboard/infrastructure", icon: Cloud },
      { name: "Events", href: "/dashboard/events", icon: CalendarRange },
      { name: "Planned Events", href: "/dashboard/planned-events", icon: CalendarClock },
      { name: "Capacity", href: "/dashboard/capacity", icon: Gauge },
      { name: "Event Planner", href: "/dashboard/capacity-planner", icon: Scale },
      { name: "Correlation", href: "/dashboard/correlation", icon: Waypoints },
    ],
  },
  {
    label: "FinOps",
    items: [
      { name: "Budgets", href: "/dashboard/budgets", icon: Landmark },
      { name: "Event Cost", href: "/dashboard/event-cost", icon: Wallet },
      { name: "Recommendations", href: "/dashboard/recommendations", icon: Lightbulb },
      { name: "Commitments", href: "/dashboard/commitments", icon: Percent },
      { name: "Assets mapping", href: "/dashboard/assets-mapping", icon: Users },
    ],
  },
  {
    label: "FinOps & Analytics",
    items: [
      { name: "Cost Analytics", href: "/dashboard/finops/analytics", icon: LineChart },
      { name: "Governance & Reports", href: "/dashboard/finops/governance", icon: ShieldAlert },
      { name: "AI Integrations", href: "/dashboard/ai", icon: Sparkles },
      { name: "Dashboard Builder", href: "/dashboard/builder", icon: LayoutDashboard },
      { name: "Compliance Center", href: "/dashboard/compliance", icon: ShieldCheck },
    ],
  },
  {
    label: "Billing",
    items: [
      { name: "Billing Overview", href: "/dashboard/billing", icon: CreditCard },
      { name: "Invoices", href: "/dashboard/invoices", icon: Receipt },
      { name: "Subscriptions", href: "/dashboard/subscriptions", icon: Repeat },
      { name: "Billing Settings", href: "/dashboard/billing/settings", icon: SlidersHorizontal },
    ],
  },
  {
    label: "Platform",
    items: [
      { name: "Reports", href: "/dashboard/reports", icon: FileText },
      { name: "Alerts", href: "/dashboard/alerts", icon: Bell },
      { name: "Integrations", href: "/dashboard/integrations", icon: Plug },
      { name: "Audit", href: "/dashboard/audit", icon: ShieldCheck },
      { name: "Settings", href: "/dashboard/settings", icon: Wrench },
    ],
  },
];

export function DashboardNav({ collapsed = false }: { collapsed?: boolean }) {
  const pathname = usePathname();
  return (
    <nav className="flex flex-col gap-6 px-2 py-4">
      {sections.map((section) => (
        <div key={section.label} className={cn("space-y-1", collapsed && "px-0")}>
          {!collapsed ? (
            <p className="px-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/70">
              {section.label}
            </p>
          ) : (
            <div className="mx-auto h-px w-5 bg-border" />
          )}
          <div className="space-y-0.5">
            {section.items.map((item) => {
              const active = pathname === item.href || pathname.startsWith(item.href + "/");
              const link = (
                <Link
                  key={item.href}
                  href={item.href}
                  title={collapsed ? item.name : undefined}
                  className={cn(
                    "flex items-center gap-2.5 rounded-md px-2 py-2 text-sm font-medium transition-colors",
                    collapsed && "justify-center px-0",
                    active
                      ? "bg-primary/10 text-primary"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  )}
                >
                  <item.icon className="h-4 w-4 shrink-0" />
                  {!collapsed ? <span className="truncate">{item.name}</span> : null}
                </Link>
              );
              return link;
            })}
          </div>
        </div>
      ))}
    </nav>
  );
}
