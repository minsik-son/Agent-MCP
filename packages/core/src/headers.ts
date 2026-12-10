/**
 * Request headers an agent must never set through a tool argument (B-12).
 * Defined as rules rather than a fixed list so variants (x-forwarded-*,
 * proxy-*, agent-gate-*) are all covered.
 */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
  "expect",
]);

const CREDENTIALS = new Set(["authorization", "cookie", "x-real-ip", "forwarded"]);

export function isForbiddenHeader(name: string): boolean {
  const h = name.trim().toLowerCase();
  return (
    HOP_BY_HOP.has(h) ||
    CREDENTIALS.has(h) ||
    h.startsWith("x-forwarded-") ||
    h.startsWith("proxy-") ||
    h.startsWith("agent-gate-") ||
    h.startsWith("sec-")
  );
}
