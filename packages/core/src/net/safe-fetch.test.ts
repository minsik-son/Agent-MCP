import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertSafeUrl, createSafeFetch, UnsafeUrlError, type LookupFn } from "./safe-fetch.ts";

let server: Server;
let port: number;
let hits = 0;

beforeAll(async () => {
  server = createServer((_req, res) => {
    hits++;
    res.end("ok");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

/** A resolver that answers differently on each call, like a rebinding attacker's DNS. */
function rebindingLookup(answers: string[]): LookupFn & { calls: number } {
  const fn = ((_host, _opts, cb) => {
    const address = answers[Math.min(fn.calls, answers.length - 1)]!;
    fn.calls++;
    cb(null, [{ address, family: address.includes(":") ? 6 : 4 }]);
  }) as LookupFn & { calls: number };
  fn.calls = 0;
  return fn;
}

describe("assertSafeUrl", () => {
  const prod = { allowHttp: false, allowPrivate: false };

  it("refuses http in production settings", () => {
    expect(() => assertSafeUrl("http://api.example.com/x", prod)).toThrow(/Only https/);
    expect(() => assertSafeUrl("https://api.example.com/x", prod)).not.toThrow();
  });

  it.each([
    "https://127.0.0.1/",
    "https://[::1]/",
    "https://198.18.0.1/",
    "https://[64:ff9b::7f00:1]/",
    "https://localhost/",
    "https://db.internal/",
    "https://user:pass@api.example.com/",
    "ftp://api.example.com/",
  ])("refuses %s", (url) => {
    expect(() => assertSafeUrl(url, prod)).toThrow(UnsafeUrlError);
  });
});

describe("createSafeFetch", () => {
  it("connects through the injected resolver when the address is allowed", async () => {
    const lookup = rebindingLookup(["127.0.0.1"]);
    const f = createSafeFetch({ allowHttp: true, allowPrivate: true, lookup });
    const res = await f.fetch(`http://api.test:${port}/`);
    expect(await res.text()).toBe("ok");
    expect(lookup.calls).toBeGreaterThan(0);
    await f.close();
  });

  it("refuses to connect when DNS rebinds to a private address (B-05)", async () => {
    // First answer public (what a pre-check would see), then loopback at connect time.
    const lookup = rebindingLookup(["93.184.215.14", "127.0.0.1"]);
    lookup.calls = 1; // the pre-check already consumed the public answer
    const f = createSafeFetch({ allowHttp: true, allowPrivate: false, lookup });
    const before = hits;
    await expect(f.fetch(`http://rebind.test:${port}/`)).rejects.toBeInstanceOf(UnsafeUrlError);
    expect(hits).toBe(before);
    await f.close();
  });

  it("does not follow redirects", async () => {
    const redirect = createServer((_req, res) => {
      res.statusCode = 302;
      res.setHeader("location", "http://169.254.169.254/latest/meta-data/");
      res.end();
    });
    await new Promise<void>((r) => redirect.listen(0, "127.0.0.1", () => r()));
    const p = (redirect.address() as AddressInfo).port;
    const f = createSafeFetch({ allowHttp: true, allowPrivate: true });
    const res = await f.fetch(`http://127.0.0.1:${p}/`);
    expect(res.status).toBe(302);
    await f.close();
    await new Promise<void>((r) => redirect.close(() => r()));
  });
});
