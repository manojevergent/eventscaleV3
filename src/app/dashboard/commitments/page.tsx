"use client";

import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

export default function CommitmentsPage() {
  const [items, setItems] = useState<Array<Record<string, string | number>>>([]);
  const [loading, setLoading] = useState(false);

  async function load() {
    const res = await fetch("/api/commitments");
    const json = await res.json();
    setItems(json.items || []);
  }
  useEffect(() => {
    load();
  }, []);

  async function sync() {
    setLoading(true);
    await fetch("/api/commitments", { method: "POST" });
    await load();
    setLoading(false);
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Commitment coverage</h1>
          <p className="text-sm text-muted-foreground">Savings Plans / Reserved mix from AWS Cost Explorer purchase type, stored in ClickHouse.</p>
        </div>
        <Button onClick={sync} disabled={loading}>{loading ? "Syncing…" : "Sync from AWS"}</Button>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Coverage</CardTitle>
          <CardDescription>On-demand vs committed spend for connected AWS accounts.</CardDescription>
        </CardHeader>
        <CardContent>
          {items.length === 0 ? (
            <p className="text-sm text-muted-foreground">No coverage rows yet. Connect live AWS credentials and sync.</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="py-2">Account</th>
                  <th>Kind</th>
                  <th>Coverage %</th>
                  <th>On-demand $</th>
                </tr>
              </thead>
              <tbody>
                {items.map((r) => (
                  <tr key={String(r.id)} className="border-b">
                    <td className="py-2">{String(r.account_id)}</td>
                    <td>{String(r.kind)}</td>
                    <td>{Number(r.coverage_pct).toFixed(1)}</td>
                    <td>{Number(r.on_demand_cost).toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
