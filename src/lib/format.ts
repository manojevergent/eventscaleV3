const compactFmt = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});

const currencyFmt = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 2,
});

const currencyCompactFmt = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 1,
});

export function fmtCurrency(n: number): string {
  return currencyFmt.format(n);
}

export function fmtCurrencyCompact(n: number): string {
  return currencyCompactFmt.format(n);
}

// Hourly rates are small enough that 2 decimals lose the signal — a $0.0104/hr
// t3.micro and a $0.0052/hr alarm both render as "$0.01". Widen the precision
// for sub-dollar rates only, so fleet-level figures stay readable.
export function fmtHourly(n: number | null | undefined): string {
  const v = Number(n) || 0;
  if (v === 0) return "$0";
  const digits = Math.abs(v) >= 100 ? 2 : Math.abs(v) >= 1 ? 3 : 4;
  return "$" + v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function fmtNumber(n: number): string {
  return new Intl.NumberFormat("en-US").format(Math.round(n));
}

export function fmtCompact(n: number): string {
  return compactFmt.format(n);
}

export function fmtPct(n: number, digits = 1): string {
  return n.toFixed(digits) + "%";
}

export function fmtMs(ms: number): string {
  if (ms >= 1000) return (ms / 1000).toFixed(2) + "s";
  return Math.round(ms) + "ms";
}

export function fmtDateTime(iso: string | Date | null | undefined): string {
  if (!iso) return "—";
  const d = typeof iso === "string" ? new Date(iso) : iso;
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function fmtDate(iso: string | Date | null | undefined): string {
  if (!iso) return "—";
  const d = typeof iso === "string" ? new Date(iso) : iso;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function fmtDurationMin(minutes: number): string {
  if (minutes < 60) return Math.round(minutes) + "m";
  if (minutes < 1440) return (minutes / 60).toFixed(1) + "h";
  return (minutes / 1440).toFixed(1) + "d";
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .map((p) => p[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

export function safePct(part: number, total: number): number {
  return total === 0 ? 0 : (part / total) * 100;
}
