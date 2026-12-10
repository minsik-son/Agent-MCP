/**
 * Decides whether an IP address is a public (global unicast) address that the
 * gateway may connect to. This is an allow-list (B-05): anything not known to
 * be globally routable unicast is refused.
 */
import { BlockList, isIP } from "node:net";

// IPv4 special-purpose ranges (IANA registry) that are not global unicast.
const V4_DENY = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.31.196.0", 24], // AS112
  ["192.52.193.0", 24], // AMT
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16], // private
  ["192.175.48.0", 24], // AS112
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved + broadcast
] as const) {
  V4_DENY.addSubnet(net, prefix, "ipv4");
}

// IPv6: only 2000::/3 is global unicast; inside it, refuse special ranges.
const V6_GLOBAL = new BlockList();
V6_GLOBAL.addSubnet("2000::", 3, "ipv6");
const V6_DENY = new BlockList();
for (const [net, prefix] of [
  ["2001::", 23], // IETF protocol assignments (Teredo, ORCHID, benchmarking...)
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4: embeds an arbitrary IPv4 address
  ["3fff::", 20], // documentation
] as const) {
  V6_DENY.addSubnet(net, prefix, "ipv6");
}

function expandV6(address: string): number[] | null {
  // Handle an embedded dotted IPv4 tail (e.g. ::ffff:1.2.3.4).
  let a = address.toLowerCase();
  const v4tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(a)?.[1];
  if (v4tail) {
    const o = v4tail.split(".").map(Number);
    a = a.slice(0, -v4tail.length) + `${((o[0]! << 8) | o[1]!).toString(16)}:${((o[2]! << 8) | o[3]!).toString(16)}`;
  }
  const [head, tail] = a.split("::");
  const h = head ? head.split(":") : [];
  const t = tail !== undefined && tail !== "" ? tail.split(":") : [];
  const fill = a.includes("::") ? 8 - h.length - t.length : 0;
  const groups = [...h, ...Array(fill).fill("0"), ...t].map((g) => parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

export function isGlobalUnicast(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, "").split("%")[0]!;
  const family = isIP(ip);
  if (family === 4) return !V4_DENY.check(ip, "ipv4");
  if (family !== 6) return false;

  const g = expandV6(ip);
  if (!g) return false;
  // IPv4-mapped (::ffff:a.b.c.d): judge the embedded IPv4 address.
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    const v4 = `${g[6]! >> 8}.${g[6]! & 0xff}.${g[7]! >> 8}.${g[7]! & 0xff}`;
    return !V4_DENY.check(v4, "ipv4");
  }
  return V6_GLOBAL.check(ip, "ipv6") && !V6_DENY.check(ip, "ipv6");
}
