// Server-side request forgery guard. Validates that an outbound URL cannot
// target loopback, link-local, private or cloud-metadata addresses before the
// app POSTs to it (alert/webhook/New Relic delivery). Node-only — never import
// from Edge middleware (uses node:dns / node:net).

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

// (base, prefixBits) for IPv4 private / non-routable ranges.
const PRIVATE_V4: Array<[number, number]> = [
  [0x00000000, 8], // 0.0.0.0/8
  [0x0a000000, 8], // 10.0.0.0/8
  [0x7f000000, 8], // 127.0.0.0/8 loopback
  [0xa9fe0000, 16], // 169.254.0.0/16 link-local / cloud metadata
  [0xac100000, 12], // 172.16.0.0/12
  [0xc0a80000, 16], // 192.168.0.0/16
  [0x64400000, 10], // 100.64.0.0/10 CGNAT
  [0xffffffff, 32], // 255.255.255.255
];

const BLOCKED_HOSTS = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata.google.com",
  "instance-data",
  "instance-data.ec2.internal",
  "metadata",
  "169.254.169.254",
  "0.0.0.0",
  "::1",
  "::",
]);

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, oct) => (acc << 8) | Number(oct), 0) >>> 0;
}

function isPrivateIpv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  return PRIVATE_V4.some(([base, bits]) => n >>> (32 - bits) === base >>> (32 - bits));
}

function isPrivateIpv6(ip: string): boolean {
  const h = ip.toLowerCase().replace(/%[a-z0-9]+$/i, "");
  if (h === "::" || h === "::1") return true;
  if (h.startsWith("fe8") || h.startsWith("fe9") || h.startsWith("fea") || h.startsWith("feb")) return true; // fe80::/10 link-local
  if (h.startsWith("fc") || h.startsWith("fd")) return true; // fc00::/7 unique-local
  if (h.startsWith("ff")) return true; // multicast
  return false;
}

function isIpPrivate(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return isPrivateIpv4(ip);
  if (v === 6) return isPrivateIpv6(ip);
  return false;
}

export async function isSsrfSafeUrl(raw: string): Promise<{ ok: boolean; reason?: string }> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "invalid URL" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, reason: "only http/https URLs are allowed" };
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (BLOCKED_HOSTS.has(host) || host.endsWith(".localhost") || host.endsWith(".local")) {
    return { ok: false, reason: "local hostname blocked" };
  }
  if (isIP(host) !== 0) {
    if (isIpPrivate(host)) return { ok: false, reason: "private/link-local IP blocked" };
    return { ok: true };
  }
  // Resolve hostnames and reject any answer in a private range (also mitigates
  // DNS-rebinding attempts at check time).
  try {
    const addrs = await lookup(host, { all: true, verbatim: true });
    for (const a of addrs) {
      if (isIpPrivate(a.address)) {
        return { ok: false, reason: `resolves to blocked address ${a.address}` };
      }
    }
  } catch {
    return { ok: false, reason: "DNS resolution failed" };
  }
  return { ok: true };
}

export function assertHttpsUrl(raw: string): { ok: boolean; reason?: string } {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return { ok: false, reason: "must use https" };
    return { ok: true };
  } catch {
    return { ok: false, reason: "invalid URL" };
  }
}
