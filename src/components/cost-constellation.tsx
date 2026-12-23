"use client";

import React, { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { fmtCurrency } from "@/lib/format";
import { Sparkles, Server } from "lucide-react";
import { AwsServiceIcon, resolveAwsService } from "@/components/aws-service-icon";

interface ConstellationNode {
  id: string;
  name: string;
  service: string;
  cost: number;
  status: "normal" | "warning" | "critical";
  x: number;
  y: number;
}

export function CostConstellation() {
  const [selectedNode, setSelectedNode] = useState<ConstellationNode | null>(null);

  const nodes: ConstellationNode[] = [
    { id: "n-1", name: "ClickHouse Analytics", service: "Database", cost: 48500, status: "critical", x: 35, y: 40 },
    { id: "n-2", name: "Production K8s Cluster", service: "Compute", cost: 32000, status: "warning", x: 65, y: 30 },
    { id: "n-3", name: "Kafka Event Bus", service: "Streaming", cost: 18400, status: "normal", x: 20, y: 70 },
    { id: "n-4", name: "AI OpenRouter Gateway", service: "AI / LLM", cost: 14200, status: "normal", x: 75, y: 75 },
    { id: "n-5", name: "Blob Storage S3", service: "Storage", cost: 9800, status: "normal", x: 50, y: 55 },
  ];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Sparkles className="h-5 w-5 text-primary" /> Interactive Cost Constellation Map
        </CardTitle>
        <CardDescription>Visual cluster map weighted by monthly spend. Click any node to inspect telemetry.</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="relative h-72 w-full rounded-xl border bg-muted/20 overflow-hidden flex items-center justify-center p-4">
          <svg className="absolute inset-0 h-full w-full pointer-events-none opacity-20">
            <line x1="35%" y1="40%" x2="50%" y2="55%" stroke="currentColor" strokeWidth="2" strokeDasharray="4 4" />
            <line x1="65%" y1="30%" x2="50%" y2="55%" stroke="currentColor" strokeWidth="2" />
            <line x1="20%" y1="70%" x2="50%" y2="55%" stroke="currentColor" strokeWidth="2" />
            <line x1="75%" y1="75%" x2="50%" y2="55%" stroke="currentColor" strokeWidth="2" strokeDasharray="4 4" />
          </svg>

          {nodes.map((n) => {
            const size = Math.max(48, Math.min(84, Math.sqrt(n.cost) * 0.35));
            return (
              <div
                key={n.id}
                onClick={() => setSelectedNode(n)}
                style={{ left: `${n.x}%`, top: `${n.y}%` }}
                className={`absolute -translate-x-1/2 -translate-y-1/2 cursor-pointer group transition-all duration-300 hover:scale-110`}
              >
                <div
                  style={{ width: size, height: size }}
                  className={`rounded-full flex flex-col items-center justify-center p-2 text-center shadow-lg transition-all ${
                    n.status === "critical"
                      ? "bg-red-500/20 border-2 border-red-500 text-red-600 animate-pulse"
                      : n.status === "warning"
                      ? "bg-amber-500/20 border-2 border-amber-500 text-amber-600"
                      : "bg-primary/10 border-2 border-primary/30 text-primary"
                  }`}
                >
                  {resolveAwsService(n.service) ? (
                    <AwsServiceIcon service={n.service} size={18} variant="solid" />
                  ) : (
                    <Server className="h-4 w-4 shrink-0" />
                  )}
                  <span className="text-[10px] font-bold truncate max-w-[70px]">{n.name}</span>
                  <span className="text-[9px] font-mono opacity-80">{fmtCurrency(n.cost)}</span>
                </div>
              </div>
            );
          })}
        </div>

        {selectedNode && (
          <div className="mt-4 flex items-center justify-between rounded-lg border bg-muted/40 p-3 text-sm">
            <div className="flex items-center gap-2">
              <AwsServiceIcon service={selectedNode.service} size={17} />
              <span>
                <span className="font-semibold">{selectedNode.name}</span> ({selectedNode.service}) — Spend: <span className="font-mono font-bold">{fmtCurrency(selectedNode.cost)}</span>
              </span>
            </div>
            <Badge variant={selectedNode.status === "critical" ? "destructive" : "secondary"}>
              {selectedNode.status}
            </Badge>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
