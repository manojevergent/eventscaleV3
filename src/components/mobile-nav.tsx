"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { CalendarRange, ChartSpline, Cloud, DollarSign, FileText, LayoutDashboard, Plug, Wrench } from "lucide-react";
import { cn } from "@/lib/utils";

const items = [
  { name: "Overview", href: "/dashboard/overview", icon: LayoutDashboard },
  { name: "Cost", href: "/dashboard/cost", icon: DollarSign },
  { name: "Trends", href: "/dashboard/trends", icon: ChartSpline },
  { name: "Assets", href: "/dashboard/infrastructure", icon: Cloud },
  { name: "Events", href: "/dashboard/events", icon: CalendarRange },
  { name: "Reports", href: "/dashboard/reports", icon: FileText },
  { name: "Integrations", href: "/dashboard/integrations", icon: Plug },
  { name: "Settings", href: "/dashboard/settings", icon: Wrench },
];

export function MobileNav() {
  const pathname = usePathname();
  return (
    <nav className="flex gap-1 overflow-x-auto border-t bg-background px-3 py-2 md:hidden">
      {items.map((item) => {
        const active = pathname === item.href || pathname.startsWith(item.href + "/");
        return (
          <Link
            key={item.href}
            href={item.href}
            className={cn(
              "flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium",
              active ? "bg-primary/10 text-primary" : "text-muted-foreground"
            )}
          >
            <item.icon className="h-4 w-4" />
            {item.name}
          </Link>
        );
      })}
    </nav>
  );
}
