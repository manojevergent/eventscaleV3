"use client";

import { useEffect, useState } from "react";
import { Activity } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export function ActiveEventsCard() {
  const [count, setCount] = useState<number | null>(null);
  const [today, setToday] = useState<number | null>(null);

  useEffect(() => {
    fetch("/api/events")
      .then((r) => r.json())
      .then((json) => {
        const events: Array<{ status: string; startedAt: string }> = json.events || [];
        setCount(events.filter((e) => e.status === "active").length);
        const now = new Date();
        setToday(
          events.filter((e) => {
            const d = new Date(e.startedAt);
            return d.toDateString() === now.toDateString();
          }).length
        );
      })
      .catch(() => {});
  }, []);

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <div>
          <CardTitle>Active Events</CardTitle>
          <CardDescription>Events currently in flight across regions</CardDescription>
        </div>
        <Activity className="h-5 w-5 text-primary" />
      </CardHeader>
      <CardContent>
        <div className="text-3xl font-bold">{count === null ? "—" : count}</div>
        <p className="text-sm text-muted-foreground">
          {today === null ? "…" : today + " event(s) started today"}
        </p>
      </CardContent>
    </Card>
  );
}
