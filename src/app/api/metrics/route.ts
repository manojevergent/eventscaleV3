import { NextRequest, NextResponse } from "next/server";
import { getMetricSeries, type MetricKind, type MetricPeriod } from "@/lib/metric-series";

export async function GET(request: NextRequest) {
  const metric: MetricKind = request.nextUrl.searchParams.get("metric") === "cost" ? "cost" : "requests";
  const period: MetricPeriod = request.nextUrl.searchParams.get("period") === "7d" ? "7d" : "1d";
  const data = await getMetricSeries(metric, period);
  return NextResponse.json(data);
}
