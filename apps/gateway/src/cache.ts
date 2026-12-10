/**
 * In-instance TTL cache (ADR-5). No Redis: each gateway instance keeps its own
 * copy for a few seconds, so turning a tool off or revoking a consent takes
 * effect within the TTL. LRU-bounded.
 */
export interface TtlCacheOptions {
  ttlMs: number;
  /** After expiry, keep serving the old value this long while one refresh runs in the background. */
  staleMs?: number;
  maxEntries?: number;
  now?: () => number;
}

interface Entry<V> {
  value: V;
  at: number;
}

export class TtlCache<V> {
  private readonly entries = new Map<string, Entry<V>>();
  private readonly inflight = new Map<string, Promise<V>>();
  private readonly ttlMs: number;
  private readonly staleMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(opts: TtlCacheOptions) {
    this.ttlMs = opts.ttlMs;
    this.staleMs = opts.staleMs ?? 0;
    this.maxEntries = opts.maxEntries ?? 5_000;
    this.now = opts.now ?? Date.now;
  }

  /** Returns the cached value, or loads it (one load per key at a time). */
  async get(key: string, load: () => Promise<V>): Promise<V> {
    const hit = this.entries.get(key);
    const age = hit ? this.now() - hit.at : Infinity;
    if (hit && age < this.ttlMs) {
      // Refresh LRU position.
      this.entries.delete(key);
      this.entries.set(key, hit);
      return hit.value;
    }
    if (hit && age < this.ttlMs + this.staleMs) {
      // Stale-while-revalidate: a failed refresh keeps the old value until the window ends.
      void this.refresh(key, load).catch((e: unknown) => console.error("[gateway] cache refresh failed", e));
      return hit.value;
    }
    return this.refresh(key, load);
  }

  private refresh(key: string, load: () => Promise<V>): Promise<V> {
    let pending = this.inflight.get(key);
    if (!pending) {
      pending = load()
        .then((value) => {
          this.set(key, value);
          return value;
        })
        .finally(() => this.inflight.delete(key));
      this.inflight.set(key, pending);
    }
    return pending;
  }

  private set(key: string, value: V) {
    this.entries.delete(key);
    this.entries.set(key, { value, at: this.now() });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value as string;
      this.entries.delete(oldest);
    }
  }

  get size() {
    return this.entries.size;
  }
}
