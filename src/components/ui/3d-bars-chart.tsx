"use client";

import React, { useState } from "react";
import { fmtCurrency } from "@/lib/format";

interface BarItem {
  name: string;
  value: number;
  color?: string;
}

interface ThreeDimensionalBarChartProps {
  data: BarItem[];
  height?: number;
  format?: (n: number) => string;
}

export function ThreeDimensionalBarChart({
  data = [],
  height = 200,
  format = fmtCurrency,
}: ThreeDimensionalBarChartProps) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  if (!data || data.length === 0) {
    return <div className="flex items-center justify-center text-sm text-muted-foreground" style={{ height }}>No data available</div>;
  }

  const maxVal = Math.max(...data.map((d) => d.value)) || 1;
  const barWidth = Math.min(40, Math.max(8, Math.floor(400 / Math.max(4, data.length))));
  const depth = Math.min(10, Math.max(4, Math.floor(barWidth * 0.4))); // 3D extrusion depth

  const defaultColors = ["#10b981", "#3b82f6", "#8b5cf6", "#f59e0b", "#ec4899", "#06b6d4"];

  return (
    <div className="relative w-full max-w-full flex flex-col items-center justify-end overflow-hidden" style={{ height }}>
      {/* Tooltip */}
      {hoveredIndex !== null && data[hoveredIndex] && (
        <div className="absolute top-0 z-10 rounded-md border bg-popover px-3 py-1.5 text-xs shadow-md animate-fade-in text-popover-foreground">
          <span className="font-semibold">{data[hoveredIndex].name}</span>:{" "}
          <span className="font-mono font-bold text-emerald-600">{format(data[hoveredIndex].value)}</span>
        </div>
      )}

      <div className="flex items-end justify-center gap-1.5 w-full max-w-full h-full pt-8 pb-2 px-2 overflow-hidden">
        {data.map((item, idx) => {
          const barHeight = Math.max(12, Math.round((item.value / maxVal) * (height - 65)));
          const baseColor = item.color || defaultColors[idx % defaultColors.length];
          const isHovered = hoveredIndex === idx;

          return (
            <div
              key={idx}
              className="relative flex flex-col items-center group cursor-pointer shrink-0"
              onMouseEnter={() => setHoveredIndex(idx)}
              onMouseLeave={() => setHoveredIndex(null)}
              style={{ width: barWidth + depth }}
            >
              {/* 3D SVG Bar */}
              <svg
                width={barWidth + depth}
                height={barHeight + depth}
                className="overflow-visible transition-all duration-300 group-hover:scale-105"
              >
                <g transform={`translate(0, ${depth})`}>
                  {/* Right Side Face (Darker) */}
                  <polygon
                    points={`${barWidth},0 ${barWidth + depth},-${depth} ${barWidth + depth},${barHeight - depth} ${barWidth},${barHeight}`}
                    fill={adjustColor(baseColor, -35)}
                  />
                  {/* Top Face (Lighter) */}
                  <polygon
                    points={`0,0 ${depth},-${depth} ${barWidth + depth},-${depth} ${barWidth},0`}
                    fill={adjustColor(baseColor, 25)}
                  />
                  {/* Front Face */}
                  <rect
                    x="0"
                    y="0"
                    width={barWidth}
                    height={barHeight}
                    fill={baseColor}
                    rx="2"
                    opacity={isHovered ? 1 : 0.9}
                  />
                </g>
              </svg>

              {/* Label */}
              <span className="mt-2 text-[10px] font-medium text-muted-foreground truncate max-w-[65px] text-center" title={item.name}>
                {item.name}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// Helper to darken/lighten color for 3D faces
function adjustColor(hex: string, amount: number): string {
  let color = hex.replace("#", "");
  if (color.length === 3) {
    color = color.split("").map((c) => c + c).join("");
  }
  const num = parseInt(color, 16);
  let r = (num >> 16) + amount;
  let g = ((num >> 8) & 0x00ff) + amount;
  let b = (num & 0x0000ff) + amount;

  r = Math.min(255, Math.max(0, r));
  g = Math.min(255, Math.max(0, g));
  b = Math.min(255, Math.max(0, b));

  return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
}
