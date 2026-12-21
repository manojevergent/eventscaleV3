// Pure helpers shared by planned-event sync and duplicate detection.

export function parseEventMs(value: string | null | undefined): number {
  const raw = String(value || "").trim();
  if (!raw) return NaN;
  const hasTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw);
  const iso = raw.includes("T") ? raw : raw.replace(" ", "T");
  return new Date(hasTz ? iso : iso + "Z").getTime();
}

export function normalizeEventTitle(summary: string): string {
  return String(summary || "")
    .toLowerCase()
    .replace(/^(nv|in|ir|ty)[-:\s]+/i, "")
    .replace(/concurrency/gi, " ")
    .replace(/[<>]/g, " ")
    .replace(/\b\d+\s*k\b/gi, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function titleSimilarity(a: string, b: string): number {
  const na = normalizeEventTitle(a);
  const nb = normalizeEventTitle(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const ta = new Set(na.split(" ").filter((w) => w.length >= 2));
  const tb = new Set(nb.split(" ").filter((w) => w.length >= 2));
  let inter = 0;
  for (const w of ta) if (tb.has(w)) inter++;
  const union = ta.size + tb.size - inter;
  return union > 0 ? inter / union : 0;
}

// Fingerprint for exact sync-time duplicates: same customer, same normalized
// title, same start minute and same end minute. Near-duplicates with different
// durations/titles are still detected later for manual review.
export function exactEventFingerprint(ev: {
  customer: string;
  summary: string;
  startsAt: string;
  endsAt: string;
}): string {
  const startMs = parseEventMs(ev.startsAt);
  const endMs = parseEventMs(ev.endsAt);
  const startBucket = Number.isFinite(startMs) ? Math.round(startMs / 60000) : String(ev.startsAt);
  const endBucket = Number.isFinite(endMs) ? Math.round(endMs / 60000) : String(ev.endsAt);
  return [
    String(ev.customer || "").trim().toLowerCase(),
    normalizeEventTitle(ev.summary),
    startBucket,
    endBucket,
  ].join("|");
}
