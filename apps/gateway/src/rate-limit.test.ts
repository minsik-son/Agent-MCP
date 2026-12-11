/** Default call limits (PR-17, B-25). */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, type AppConfig } from "./app.ts";
import { TokenBuckets } from "./rate-limit.ts";
import { InMemoryStore, type GatewayToolRow } from "./store.ts";
import { createTestAuthority, TEST_GATEWAY, TEST_ISSUER, type TestAuthority } from "./testing.ts";

describe("TokenBuckets", () => {
  it("allows a full bucket, then refills continuously", () => {
    let t = 0;
    const b = new TokenBuckets(() => t);
    const rule = { perMinute: 60 };
    for (let i = 0; i < 60; i++) expect(b.take([{ key: "c", rule }])).toBeNull();
    expect(b.take([{ key: "c", rule }])).toBe(1);
    t += 1_000;
    expect(b.take([{ key: "c", rule }])).toBeNull();
    expect(b.take([{ key: "c", rule }])).toBe(1);
    // Other keys are independent.
    expect(b.take([{ key: "d", rule }])).toBeNull();
  });

  it("takes from every bucket or from none", () => {
    const t = 0;
    const b = new TokenBuckets(() => t);
    const project = { perMinute: 3 };
    const consent = { perMinute: 60 };
    for (let i = 0; i < 3; i++) expect(b.take([{ key: `c${i}`, rule: consent }, { key: "p", rule: project }])).toBeNull();
    // The project is empty: the consent bucket is not charged.
    expect(b.take([{ key: "c9", rule: consent }, { key: "p", rule: project }])).toBe(20);
    for (let i = 0; i < 60; i++) expect(b.take([{ key: "c9", rule: consent }])).toBeNull();
  });
});

describe("gateway limits", () => {
  const tool: GatewayToolRow = {
    id: "00000000-0000-4000-8000-0000000000d1",
    name: "list_orders",
    description: "List orders",
    method: "GET",
    path: "/orders",
    inputSchema: { type: "object", properties: {} },
    access: "read",
    binding: { params: [] },
  };
  let api: Server;
  let gateway: Server;
  let app: ReturnType<typeof createApp>;
  let base: string;
  let store: InMemoryStore;
  let authority: TestAuthority;
  let clock = Date.now();
  let upstreamCalls = 0;

  beforeAll(async () => {
    api = createServer((_req, res) => {
      upstreamCalls++;
      res.setHeader("content-type", "application/json");
      res.end("{}");
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    authority = await createTestAuthority();
    store = new InMemoryStore([{ id: "pl", slug: "limited", name: "Limited", upstreamBaseUrl: `http://127.0.0.1:${(api.address() as AddressInfo).port}` }], { pl: [tool] });
    const config: AppConfig = {
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      ALLOWED_HOSTS: undefined,
      ALLOW_PRIVATE_UPSTREAMS: true,
      UPSTREAM_TIMEOUT_MS: 5_000,
      UPSTREAM_MAX_RESPONSE_BYTES: 100_000,
      GATEWAY_PUBLIC_URL: TEST_GATEWAY,
      AUTH_ISSUER: TEST_ISSUER,
      AUTH_JWKS_URL: undefined,
      ASSERTION_JWKS: undefined,
      RATE_LIMIT_PROJECT_PER_MIN: 100,
    };
    app = createApp(config, store, { jwks: authority.jwks, now: () => clock });
    gateway = app.listen(0, "127.0.0.1");
    await new Promise((r) => gateway.once("listening", r));
    base = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => gateway.close(() => r()));
    await new Promise<void>((r) => api.close(() => r()));
  });

  async function connect() {
    const { token, consentId } = await authority.grant(store, "limited");
    const client = new Client({ name: "test-client", version: "0.0.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp/limited`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
    return { client, consentId };
  }

  it("refuses the 61st call in a minute for one consent and audits it as rate_limited", async () => {
    const { client, consentId } = await connect();
    upstreamCalls = 0;
    for (let i = 0; i < 60; i++) expect((await client.callTool({ name: "list_orders", arguments: {} })).isError).toBeFalsy();
    const refused = await client.callTool({ name: "list_orders", arguments: {} });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toContain("Too many requests");
    expect(upstreamCalls).toBe(60);
    await app.audit.flush();
    const rows = store.audit.filter((r) => r.consentId === consentId);
    expect(rows).toHaveLength(61);
    expect(rows.at(-1)).toMatchObject({ status: "denied", reason: "rate_limited" });

    // A second later one more call fits.
    clock += 1_000;
    expect((await client.callTool({ name: "list_orders", arguments: {} })).isError).toBeFalsy();
    await client.close();
  });

  it("limits the whole project across consents", async () => {
    clock += 120_000;
    const a = await connect();
    const b = await connect();
    for (let i = 0; i < 50; i++) await a.client.callTool({ name: "list_orders", arguments: {} });
    for (let i = 0; i < 50; i++) await b.client.callTool({ name: "list_orders", arguments: {} });
    const refused = await b.client.callTool({ name: "list_orders", arguments: {} });
    expect(refused.isError).toBe(true);
    await a.client.close();
    await b.client.close();
  });
});
