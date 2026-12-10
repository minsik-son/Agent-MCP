import type { RequestHandler } from "express";

/**
 * Fixed-window limit per client IP (ADR-3: DCR at 20 per IP per hour).
 * In memory per instance; PR-17 moves shared limits to the edge.
 */
export function perIpLimit(max: number, windowMs: number): RequestHandler {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (req, res, next) => {
    const now = Date.now();
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
    const key = req.ip ?? "unknown";
    const entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    if (++entry.count > max) {
      res.set("retry-after", String(Math.ceil((entry.resetAt - now) / 1000)));
      res.status(429).json({ error: "too_many_requests", error_description: "Too many client registrations. Try again later." });
      return;
    }
    next();
  };
}
