// Auto-parse customer names out of raw entity / transaction / metric labels.
// New Relic-style entity names embed the customer as a prefix, e.g.
//   "Netflix/getEntitlements."     -> "Netflix"
//   "acme-corp/checkout.api"       -> "Acme Corp"
//   "WayneEnterprises/payments"    -> "Wayne Enterprises"
//   "globex-payments-api"          -> "Globex"

const SUFFIX_WORDS = [
  "prod",
  "production",
  "staging",
  "stage",
  "dev",
  "development",
  "test",
  "qa",
  "demo",
  "sandbox",
  "lab",
  "api",
  "apiv1",
  "apiv2",
  "service",
  "svc",
  "backend",
  "frontend",
  "web",
  "app",
];

export function parseCustomerName(raw: string): string {
  if (!raw) return "";
  const cleaned = raw
    // strip newlines, quotes, trailing punctuation
    .replace(/["\n\r\t]/g, " ")
    .split("/")[0]
    .trim()
    .replace(/[._\-]+$/g, "")
    .trim();

  const parts = cleaned.split(/[._\- ]+/).filter(Boolean);

  // Remove trailing environment / layer words ("globex-payments-api" -> Globex Payments).
  while (parts.length > 1) {
    const last = parts[parts.length - 1].toLowerCase();
    if (SUFFIX_WORDS.includes(last)) parts.pop();
    else break;
  }
  if (parts.length === 0) return "";

  // Split camelCase boundaries: WayneEnterprises -> Wayne Enterprises
  const words = parts.flatMap((p) => p.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/\s+/));

  return words
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

export interface ParsedName {
  raw: string;
  name: string;
  confidence: number;
}

// Rank candidates parsed from a set of raw labels: the most frequent, longest
// result wins. Used to pick a customer when several entities map to one.
export function bestCustomerName(rawLabels: string[]): ParsedName {
  const counts = new Map<string, number>();
  let best = "";
  for (const raw of rawLabels) {
    const name = parseCustomerName(raw);
    if (!name) continue;
    counts.set(name, (counts.get(name) || 0) + 1);
    if (name.length > best.length) best = name;
  }
  if (!best) return { raw: rawLabels[0] || "", name: "", confidence: 0 };
  const count = counts.get(best) || 0;
  return { raw: rawLabels[0] || "", name: best, confidence: Math.min(1, count / 3 + 0.5) };
}

export function nameParserExamples(): Array<{ raw: string; name: string }> {
  const examples = [
    "Netflix/getEntitlements.",
    "acme-corp/checkout.api",
    "WayneEnterprises/payments",
    "globex-payments-api",
    "Umbrella-corp",
    "Initech/orders-service",
  ];
  return examples.map((raw) => ({ raw, name: parseCustomerName(raw) }));
}
