// Where a user Worker's `fetch` may go (the outbound Worker, `outbound.ts`).
//
// Refused: anything but http and https; `localhost` and the names that only
// mean something inside a network (`.local`, `.internal`, `.home.arpa`,
// `.localhost`) or to a cloud's metadata service; IP literals in private,
// loopback, link-local, carrier-grade NAT, documentation, benchmarking,
// multicast and reserved ranges, v4 and v6 (including v4-mapped and NAT64
// forms); and our own hostnames (`OWN_HOSTNAMES`), so a site cannot call the
// router's admin host or the app with the platform's standing.
//
// A Worker's subrequests leave from Cloudflare's network, not from inside
// ours, so a name that resolves to a private address does not reach one of
// our machines; the literal checks are there so nothing depends on that.

const BLOCKED_NAMES = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
  "instance-data",
  "instance-data.ec2.internal",
]);
const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".lan", ".intranet"];

function ipv4(host: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((p) => p >= 0 && p <= 255) ? parts : null;
}

/** IPv4 ranges no public request should name. */
export function blockedIpv4(parts: readonly number[]): boolean {
  const [a = 0, b = 0, c = 0] = parts;
  return (
    a === 0 || // "this network"
    a === 10 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    a === 127 ||
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224 // multicast, reserved, broadcast
  );
}

/** An IPv6 literal (without brackets) as eight 16-bit groups, or null. */
export function ipv6Groups(host: string): number[] | null {
  let text = host.toLowerCase();
  const pct = text.indexOf("%");
  if (pct >= 0) text = text.slice(0, pct);
  if (!text.includes(":")) return null;
  // A trailing dotted IPv4 (`::ffff:1.2.3.4`) becomes two groups.
  const lastColon = text.lastIndexOf(":");
  const tail = text.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = ipv4(tail);
    if (!v4) return null;
    const hi = (((v4[0] ?? 0) << 8) | (v4[1] ?? 0)).toString(16);
    const lo = (((v4[2] ?? 0) << 8) | (v4[3] ?? 0)).toString(16);
    text = `${text.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parse = (s: string) => (s === "" ? [] : s.split(":"));
  const head = parse(halves[0] ?? "");
  const rest = halves.length === 2 ? parse(halves[1] ?? "") : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const all = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...rest];
  const groups: number[] = [];
  for (const g of all) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    groups.push(parseInt(g, 16));
  }
  return groups.length === 8 ? groups : null;
}

export function blockedIpv6(g: readonly number[]): boolean {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = g;
  const embedded = [g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff];
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0) {
    if (g5 === 0 && g6 === 0 && (g7 === 0 || g7 === 1)) return true; // :: and ::1
    if (g5 === 0xffff || g5 === 0) return blockedIpv4(embedded); // v4-mapped, v4-compatible
  }
  if (g0 === 0x64 && g1 === 0xff9b) return blockedIpv4(embedded); // NAT64
  if ((g0 & 0xfe00) === 0xfc00) return true; // unique local
  if ((g0 & 0xffc0) === 0xfe80) return true; // link-local
  if ((g0 & 0xff00) === 0xff00) return true; // multicast
  if (g0 === 0x2001 && g1 === 0x0db8) return true; // documentation
  if (g0 === 0x2001 && g1 < 0x0200) return true; // IETF protocol assignments (Teredo, ORCHID, ...)
  if (g0 === 0x2002) return blockedIpv4([g1 >> 8, g1 & 0xff, g2 >> 8, g2 & 0xff]); // 6to4
  return false;
}

/** Why `url` may not be fetched by a user Worker, or null. */
export function egressRefusal(url: URL, ownHostnames: readonly string[]): string | null {
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return `${url.protocol} is not allowed`;
  }
  let host = url.hostname.toLowerCase();
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (host === "") return "no host";
  if (BLOCKED_NAMES.has(host) || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) {
    return `${host} is a private name`;
  }
  const v4 = ipv4(host);
  if (v4 && blockedIpv4(v4)) return `${host} is a private address`;
  const v6 = ipv6Groups(host);
  if (v6 && blockedIpv6(v6)) return `${host} is a private address`;
  for (const own of ownHostnames) {
    const o = own.trim().toLowerCase();
    if (o !== "" && (host === o || host.endsWith(`.${o}`)))
      return `${host} is not reachable from a site`;
  }
  return null;
}

/** `OWN_HOSTNAMES`: comma-separated hostnames, each also covering its subdomains. */
export function parseOwnHostnames(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h !== "");
}
