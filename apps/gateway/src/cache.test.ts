import { describe, expect, it } from "vitest";
import { TtlCache } from "./cache.ts";

describe("TtlCache (ADR-5)", () => {
  it("serves from memory within the TTL and reloads after it", async () => {
    let t = 0;
    let loads = 0;
    const cache = new TtlCache<number>({ ttlMs: 30_000, now: () => t });
    const load = async () => ++loads;
    expect(await cache.get("k", load)).toBe(1);
    t = 29_999;
    expect(await cache.get("k", load)).toBe(1);
    t = 30_000;
    expect(await cache.get("k", load)).toBe(2);
  });

  it("serves a stale value while one refresh runs, and keeps it if the refresh fails", async () => {
    let t = 0;
    let fail = false;
    let loads = 0;
    const cache = new TtlCache<number>({ ttlMs: 10, staleMs: 100, now: () => t });
    const load = async () => {
      loads++;
      if (fail) throw new Error("db down");
      return loads;
    };
    await cache.get("k", load);
    t = 50;
    fail = true;
    expect(await cache.get("k", load)).toBe(1); // stale, refresh fails in the background
    await new Promise((r) => setTimeout(r, 0));
    t = 200; // past the stale window: the error surfaces
    await expect(cache.get("k", load)).rejects.toThrow("db down");
  });

  it("loads once for concurrent misses and evicts the least recently used entry", async () => {
    let loads = 0;
    const cache = new TtlCache<string>({ ttlMs: 1_000, maxEntries: 2 });
    const slow = async () => {
      loads++;
      await new Promise((r) => setTimeout(r, 5));
      return "v";
    };
    await Promise.all([cache.get("a", slow), cache.get("a", slow)]);
    expect(loads).toBe(1);
    await cache.get("b", slow);
    await cache.get("a", slow); // a is now most recent
    await cache.get("c", slow); // evicts b
    expect(cache.size).toBe(2);
    await cache.get("a", slow);
    expect(loads).toBe(3);
  });
});
