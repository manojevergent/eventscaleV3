"use client";

import { useEffect, useState } from "react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

interface CostRow {
  time: string;
  current: number;
  previous: number;
  change: number;
}

export function CostTable() {
  const [rows, setRows] = useState<CostRow[]>([]);

  useEffect(() => {
    fetch("/api/metrics?metric=cost&period=7d")
      .then((r) => r.json())
      .then((d) => setRows(d.series || []))
      .catch(() => {});
  }, []);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Cost Breakdown</CardTitle>
        <CardDescription>Hourly cost from the live ledger</CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Time</TableHead>
              <TableHead>Current ($)</TableHead>
              <TableHead>Previous ($)</TableHead>
              <TableHead>Change</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r, i) => (
              <TableRow key={i}>
                <TableCell>{r.time}</TableCell>
                <TableCell>{Number(r.current).toFixed(2)}</TableCell>
                <TableCell>{Number(r.previous).toFixed(2)}</TableCell>
                <TableCell
                  className={Number(r.change) >= 0 ? "text-red-500" : "text-green-500"}
                >
                  {Number(r.change).toFixed(1)}%
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
