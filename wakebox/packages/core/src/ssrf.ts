/**
 * Pure SSRF & egress URL/IP classifier used by:
 * - Webhook Tool Proxy (`proxy.wakebox.io/mcp`)
 * - HTTP Header Proxy (`proxy.wakebox.io/http/:alias/*`)
 * - Branding / Connect callback URL validation
 * - MicroVM egress policy validation (`public_internet` vs `proxy_only`)
 */

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "host.docker.internal",
]);

function parseIpv4(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

export function isBlockedIpv4(ip: string): boolean {
  const octets = parseIpv4(ip);
  if (!octets) return false;
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8 "this network"
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // Multicast & reserved (224.0.0.0/4, 240.0.0.0/4)
  return false;
}

export function isBlockedIpv6(raw: string): boolean {
  const ip = raw.toLowerCase().replace(/^\[|\]$/g, "");
  if (!ip.includes(":")) return false;
  if (ip === "::" || ip === "::1" || ip === "0:0:0:0:0:0:0:1" || ip === "0:0:0:0:0:0:0:0") {
    return true;
  }
  // IPv4-mapped IPv6 (`::ffff:127.0.0.1` or hex form `::ffff:7f00:1`)
  const v4MappedDotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (v4MappedDotted?.[1]) {
    return isBlockedIpv4(v4MappedDotted[1]);
  }
  if (ip.startsWith("::ffff:")) {
    // Reject hex-encoded IPv4-mapped addresses conservatively unless decoded public
    return true;
  }
  const firstGroup = ip.split(":")[0] ?? "";
  const firstWord = parseInt(firstGroup || "0", 16);
  if (!Number.isNaN(firstWord)) {
    // fc00::/7 Unique Local Addresses
    if ((firstWord & 0xfe00) === 0xfc00) return true;
    // fe80::/10 Link-Local
    if ((firstWord & 0xffc0) === 0xfe80) return true;
    // ff00::/8 Multicast
    if ((firstWord & 0xff00) === 0xff00) return true;
    // 2001:db8::/32 Documentation
    if (ip.startsWith("2001:db8:") || ip.startsWith("2001:0db8:")) return true;
  }
  return false;
}

export function isBlockedIp(ip: string): boolean {
  return isBlockedIpv4(ip) || isBlockedIpv6(ip);
}

export type UrlGuardResult =
  { readonly ok: true; readonly url: URL } | { readonly ok: false; readonly reason: string };

/**
 * Validates that an outbound webhook / callback URL is a public HTTPS URL
 * with no embedded credentials, no loopback/private/link-local IP literal, and
 * no internal metadata hostname.
 */
export function validatePublicHttpsUrl(rawUrl: string): UrlGuardResult {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "Invalid URL" };
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, reason: "Only https:// URLs are allowed" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: "URLs must not embed credentials" };
  }

  const host = parsed.hostname.toLowerCase();
  if (!host) {
    return { ok: false, reason: "Missing hostname" };
  }
  if (BLOCKED_HOSTNAMES.has(host) || host.endsWith(".local") || host.endsWith(".internal")) {
    return { ok: false, reason: `Hostname "${host}" is blocked by SSRF policy` };
  }
  if (isBlockedIp(host)) {
    return { ok: false, reason: `IP address "${host}" is blocked by SSRF policy` };
  }
  // Reject integer / octal / hex IP shorthand tricks like `http://2130706433` or `0x7f000001`
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) {
    return { ok: false, reason: `Numeric host "${host}" is blocked by SSRF policy` };
  }

  return { ok: true, url: parsed };
}
