// Statistical time-series forecasting + anomaly detection with confidence
// intervals and in-sample backtesting. Pure TypeScript — no ML dependency.
//
// This replaces the old fixed-threshold + baseline-z-score heuristic with a
// legitimate seasonal model:
//
//   * Seasonal naive forecast: for each historical point, the forecast is the
//     mean of all PRIOR observations at the same season-phase (same day-of-week
//     and hour-of-day for hourly data). This is a proper seasonal model, not a
//     flat average.
//   * Residual confidence interval: for each point we compute the residual
//     (actual - forecast) and a per-season-phase residual standard deviation.
//     The 95% confidence band is forecast ± 1.96 * sigma.
//   * Anomaly = observed value above the upper confidence bound (a proper
//     residual-based statistical detector), with a true z-score = residual/sigma.
//   * Backtesting: in-sample MAPE / RMSE / MAE so the model reports its own
//     accuracy rather than an invented "confidence".

export interface SeasonalPoint {
  index: number;
  actual: number;
  forecast: number;
  lower: number;
  upper: number;
  residual: number;
  z: number;
  sigma: number;
}

export interface BacktestMetrics {
  n: number;
  mape: number; // mean absolute percentage error (%)
  rmse: number; // root mean squared error
  mae: number; // mean absolute error
  sigma: number; // residual std dev
}

export interface SeasonalFit {
  period: number;
  points: SeasonalPoint[];
  metrics: BacktestMetrics;
}

const Z_95 = 1.96;

function mean(xs: number[]): number {
  if (!xs.length) return 0;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function stdDev(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  const v = xs.reduce((a, b) => a + (b - m) * (b - m), 0) / (xs.length - 1);
  return Math.sqrt(v);
}

// Fit a seasonal naive model over an in-sample series. `period` is the
// seasonal period (e.g. 168 = 7*24 for hourly data, 7 for daily).
// The forecast for point i uses only PRIOR same-phase observations so the
// backtest is not look-ahead biased.
export function fitSeasonal(actual: number[], period: number): SeasonalFit {
  if (period < 2) period = 2;

  // Collect same-phase history as we scan forward.
  const phaseHistory: number[][] = Array.from({ length: period }, () => []);
  const points: SeasonalPoint[] = [];
  const residuals: number[] = [];

  for (let i = 0; i < actual.length; i++) {
    const phase = i % period;
    const prior = phaseHistory[phase];
    const forecast = mean(prior);
    const sigma = stdDev(prior);
    const residual = actual[i] - forecast;
    const z = sigma > 0 ? residual / sigma : residual !== 0 ? 999 : 0;
    points.push({
      index: i,
      actual: actual[i],
      forecast,
      lower: forecast - Z_95 * sigma,
      upper: forecast + Z_95 * sigma,
      residual,
      z,
      sigma,
    });
    // Only record once we have at least one prior point (so the residual is a
    // true out-of-phase forecast error, not a 0-based first point).
    if (prior.length > 0) residuals.push(residual);
    phaseHistory[phase].push(actual[i]);
  }

  const valid = points.filter((p) => p.sigma > 0 || p.forecast !== 0);
  const n = residuals.length;
  const ape = points
    .filter((p) => p.forecast !== 0)
    .map((p) => Math.abs((p.actual - p.forecast) / p.forecast));
  const mape = mean(ape) * 100;
  const rmse = Math.sqrt(mean(residuals.map((r) => r * r)));
  const mae = mean(residuals.map((r) => Math.abs(r)));

  return {
    period,
    points,
    metrics: { n, mape: round2(mape), rmse: round2(rmse), mae: round2(mae), sigma: round2(stdDev(residuals)) },
  };
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

// Detect points that exceed the upper 95% confidence bound (upward anomalies).
// `threshold` (default 0) is the minimum excess over the upper bound to flag.
export function detectAboveCI(fit: SeasonalFit, threshold = 0): SeasonalPoint[] {
  return fit.points.filter((p) => p.sigma > 0 && p.actual > p.upper + Math.max(0, threshold));
}

// Fit + summarize for a plain array, handy for endpoints.
export function forecastWithAccuracy(
  actual: number[],
  period: number
): SeasonalFit & { forecastNext: number[] } {
  const fit = fitSeasonal(actual, period);
  // One-step-ahead seasonal forecast for the next `period` points.
  const phaseMeans = fit.points
    .filter((p) => p.sigma > 0 || true)
    .reduce((acc, p) => {
      acc[p.index % period] = acc[p.index % period] || [];
      acc[p.index % period].push(p.actual);
      return acc;
    }, {} as Record<number, number[]>);
  const forecastNext: number[] = [];
  for (let i = 0; i < period; i++) {
    forecastNext.push(round2(mean(phaseMeans[i] || [])));
  }
  return { ...fit, forecastNext };
}
