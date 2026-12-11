/**
 * Default call limits (PR-17, B-25, T-12): a token bucket per consent and per
 * project, refilled continuously. Buckets live in this instance's memory
 * (ADR-5), so with N instances the real limit is up to N times higher; PR-22
 * moves to a shared counter.
 */
export interface LimitRule {
  /** Bucket size and refill per minute. */
  perMinute: number;
}

interface Bucket {
  tokens: number;
  at: number;
}

const MAX_BUCKETS = 50_000;

export class TokenBuckets {
  private readonly buckets = new Map<string, Bucket>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /**
   * Takes one token from every named bucket, or from none. Returns null when the
   * call may go ahead, else the seconds until it could.
   */
  take(keys: { key: string; rule: LimitRule }[]): number | null {
    const t = this.now();
    if (this.buckets.size > MAX_BUCKETS) this.sweep(t, keys);
    const current = keys.map(({ key, rule }) => {
      const b = this.buckets.get(key);
      const refill = b ? ((t - b.at) * rule.perMinute) / 60_000 : rule.perMinute;
      return { key, rule, tokens: Math.min(rule.perMinute, (b?.tokens ?? 0) + refill) };
    });
    const short = current.filter((c) => c.tokens < 1);
    if (short.length) {
      // Remember the refilled amount so waiting is not counted twice.
      for (const c of current) this.buckets.set(c.key, { tokens: c.tokens, at: t });
      return Math.max(...short.map((c) => Math.ceil(((1 - c.tokens) * 60) / c.rule.perMinute)));
    }
    for (const c of current) this.buckets.set(c.key, { tokens: c.tokens - 1, at: t });
    return null;
  }

  /** Drops buckets that are full again (an idle key costs nothing to forget). */
  private sweep(t: number, keep: { key: string; rule: LimitRule }[]) {
    const fastest = Math.min(...keep.map((k) => k.rule.perMinute));
    for (const [key, b] of this.buckets) {
      if (t - b.at > 60_000 * Math.max(1, 60 / fastest)) this.buckets.delete(key);
    }
  }
}
