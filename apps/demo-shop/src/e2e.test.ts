/**
 * PR-16 acceptance, in process: the demo shop's spec becomes gateway tools, the
 * gateway calls the shop with real user assertions, and the shop's handoff
 * tokens pass apps/auth's own verification (HS256 and ES256).
 */
import { generateKeyPairSync } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { generateTools, parseSpec } from "@agent-gate/core";
import { createSafeFetch } from "@agent-gate/core/net";
import { exportJWK, createRemoteJWKSet } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MemoryPayloadStore } from "auth/src/adapter.ts";
import { startHandoff, verifyHandoff } from "auth/src/identity/handoff.ts";
import { createApp as createGateway, type AppConfig } from "gateway/src/app.ts";
import { InMemoryStore, type GatewayToolRow } from "gateway/src/store.ts";
import { createTestAuthority, TEST_GATEWAY, TEST_ISSUER, type TestAuthority } from "gateway/src/testing.ts";
import { createDemoApp } from "./app.ts";
import type { DemoConfig } from "./config.ts";
import { createHandoffSigner } from "./handoff.ts";

const listen = async () => {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
};
const close = (s: Server) => new Promise<void>((r) => s.close(() => r()));

let shop: { server: Server; url: string };
let gateway: { server: Server; url: string };
let store: InMemoryStore;
let authority: TestAuthority;
let tools: GatewayToolRow[];

beforeAll(async () => {
  // The gateway first (its assertion keys are made at start-up), then the shop that trusts them.
  gateway = await listen();
  shop = await listen();
  authority = await createTestAuthority();

  const config: DemoConfig = {
    NODE_ENV: "test",
    PORT: 0,
    HOST: "127.0.0.1",
    PUBLIC_URL: shop.url,
    PROJECT_SLUG: "maple",
    AUTH_ISSUER: TEST_ISSUER,
    GATEWAY_ISSUER: TEST_GATEWAY,
    GATEWAY_JWKS_URL: `${gateway.url}/.well-known/jwks.json`,
    HANDOFF_SECRET: "test-handoff-secret-0123456789abcdef",
    HANDOFF_JWKS: undefined,
    API_KEY: undefined,
  };
  const handoff = await createHandoffSigner({ slug: "maple", audience: TEST_ISSUER, secret: config.HANDOFF_SECRET });
  shop.server.on("request", createDemoApp(config, { gatewayJwks: createRemoteJWKSet(new URL(config.GATEWAY_JWKS_URL)), handoff }));

  // What the console does with the uploaded spec (D-1): parse, generate, enable.
  const spec = await (await fetch(`${shop.url}/openapi.json`)).text();
  const { doc, serverUrl } = parseSpec(spec);
  const generated = generateTools(doc);
  expect(generated.warnings).toEqual([]);
  tools = generated.tools.map((t, i) => ({
    id: `00000000-0000-4000-8000-0000000000${String(i + 10)}`,
    name: t.name,
    description: t.description,
    method: t.method,
    path: t.path,
    inputSchema: t.inputSchema,
    access: t.access,
    binding: t.binding,
  }));
  const rules = generated.tools.flatMap((t) => (t.piiRules ?? []).map((r) => ({ ...r, tool: t.name })));
  store = new InMemoryStore(
    [{ id: "pm", slug: "maple", name: "Maple Tea Co.", upstreamBaseUrl: serverUrl, maskingPolicy: { rules } }],
    { pm: tools },
  );
  const gatewayConfig: AppConfig = {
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
  };
  gateway.server.on("request", createGateway(gatewayConfig, store, { jwks: authority.jwks }));
});

afterAll(async () => {
  await close(gateway.server);
  await close(shop.server);
});

/** A consent for one demo customer, as if they had signed in through the shop's handoff. */
async function connectAs(customerId: string, scope = "tools.read") {
  const { token, consentId } = await authority.grant(store, "maple", { scope });
  store.consents.get(consentId)!.externalSubject = customerId;
  const client = new Client({ name: "test-client", version: "0.0.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${gateway.url}/mcp/maple`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  return client;
}

const body = (r: { content?: unknown }) => (r.content as { text: string }[])[0]!.text;

describe("demo shop spec", () => {
  it("becomes three read tools and one write tool, with PII marks", () => {
    expect(tools.map((t) => [t.name, t.access])).toEqual([
      ["getMyProfile", "read"],
      ["listOrders", "read"],
      ["getOrder", "read"],
      ["cancelOrder", "write"],
    ]);
    expect(store.projects[0]!.maskingPolicy!.rules.some((r) => r.path === "orders[*].contactEmail" && r.action === "mask")).toBe(true);
  });
});

describe("through the gateway (ADR-2)", () => {
  it("shows customer A only A's orders, masked", async () => {
    const avery = await connectAs("cus_1001");
    const list = await avery.callTool({ name: "listOrders", arguments: {} });
    expect(list.isError).toBeFalsy();
    const text = body(list);
    expect(text).toContain("ord_5003");
    expect(text).not.toContain("ord_6001");
    // Masked on the way out: no email, phone or street address reaches the agent.
    expect(text).not.toContain("avery.chen@example.com");
    expect(text).not.toContain("604-555-0142");
    expect(text).not.toContain("1200 Example St");
    expect(text).toContain("Gooseneck kettle");

    // B's order id from A's connection looks like a missing order.
    const other = await avery.callTool({ name: "getOrder", arguments: { orderId: "ord_6001" } });
    expect(other.isError).toBe(true);
    expect(body(other)).toContain("404");
    await avery.close();

    const jordan = await connectAs("cus_1002");
    const theirs = body(await jordan.callTool({ name: "listOrders", arguments: {} }));
    expect(theirs).toContain("ord_6001");
    expect(theirs).not.toContain("ord_5001");
    await jordan.close();
  });

  it("refuses API calls without a valid assertion", async () => {
    expect((await fetch(`${shop.url}/api/orders`)).status).toBe(401);
    expect((await fetch(`${shop.url}/api/orders`, { headers: { authorization: "Bearer nope" } })).status).toBe(401);
    // A token from the authorization server is not an assertion (wrong typ, issuer and audience).
    const at = await authority.sign({ sub: "cus_1001", client_id: "x" }, { aud: new URL(shop.url).origin, iss: TEST_GATEWAY });
    expect((await fetch(`${shop.url}/api/orders`, { headers: { authorization: `Bearer ${at}` } })).status).toBe(401);
  });

  it("cancels an order only after the customer approves it", async () => {
    const avery = await connectAs("cus_1001", "tools.read tools.write");
    const first = await avery.callTool({ name: "cancelOrder", arguments: { orderId: "ord_5003", body: { reason: "Ordered twice" } } });
    expect(first.isError).toBe(true);
    const id = /approve\/([0-9a-f-]{36})/.exec(body(first))![1]!;
    store.decideApproval(id, true);
    const done = await avery.callTool({ name: "cancelOrder", arguments: { orderId: "ord_5003", body: { reason: "Ordered twice" } } });
    expect(done.isError).toBeFalsy();
    expect(body(done)).toContain('"status": "cancelled"');
    await avery.close();
  });
});

describe("signed handoff into apps/auth (ADR-1)", () => {
  const project = { id: "pm", slug: "maple" };

  /** Runs the shop's connect page and apps/auth's six checks on what it sends back. */
  async function handoffWith(connector: { alg: "HS256" | "ES256"; jwksUrl?: string }, shopUrl: string, secret?: string) {
    const payloads = new MemoryPayloadStore();
    const row = {
      projectId: "pm",
      kind: "signed_handoff" as const,
      connectUrl: `${shopUrl}/agent-gate/connect`,
      handoffAlg: connector.alg,
      handoffJwksUrl: connector.jwksUrl ?? null,
      oidcIssuer: null,
      oidcClientId: null,
    };
    const start = await startHandoff(payloads, row, { uid: "interaction-1", projectId: "pm" });

    // The customer signs in to the shop, then the connect page hands back to Agent Gate.
    const login = await fetch(`${shopUrl}/login`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ email: "avery.chen@example.com", password: "maple-avery", next: new URL(start).pathname + new URL(start).search }).toString(),
    });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    expect(login.headers.get("location")).toBe(new URL(start).pathname + new URL(start).search);
    const back = await fetch(start, { redirect: "manual", headers: { cookie } });
    const location = new URL(back.headers.get("location")!);
    expect(location.origin + location.pathname).toBe(`${TEST_ISSUER}/handoff/callback`);

    return verifyHandoff({
      token: location.searchParams.get("token")!,
      issuer: TEST_ISSUER,
      project,
      connector: row,
      interactionUid: "interaction-1",
      payloads,
      fetcher: createSafeFetch({ allowHttp: true, allowPrivate: true }),
      loadSecret: async () => secret ?? null,
    });
  }

  it("signs in first, then hands back the customer id (HS256)", async () => {
    const first = await fetch(`${shop.url}/agent-gate/connect?ag_request=${"a".repeat(43)}`, { redirect: "manual" });
    expect(first.headers.get("location")).toMatch(/^\/login\?next=/);
    expect(await handoffWith({ alg: "HS256" }, shop.url, "test-handoff-secret-0123456789abcdef")).toBe("cus_1001");
  });

  it("works with ES256 and the shop's JWKS URL", async () => {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = { ...(await exportJWK(privateKey)), kid: "shop-1" };
    const es = await listen();
    const handoff = await createHandoffSigner({ slug: "maple", audience: TEST_ISSUER, jwks: JSON.stringify({ keys: [jwk] }) });
    const config: DemoConfig = {
      NODE_ENV: "test",
      PORT: 0,
      HOST: "127.0.0.1",
      PUBLIC_URL: es.url,
      PROJECT_SLUG: "maple",
      AUTH_ISSUER: TEST_ISSUER,
      GATEWAY_ISSUER: TEST_GATEWAY,
      GATEWAY_JWKS_URL: `${gateway.url}/.well-known/jwks.json`,
      HANDOFF_SECRET: undefined,
      HANDOFF_JWKS: JSON.stringify({ keys: [jwk] }),
      API_KEY: undefined,
    };
    es.server.on("request", createDemoApp(config, { gatewayJwks: createRemoteJWKSet(new URL(config.GATEWAY_JWKS_URL)), handoff }));
    try {
      const keys = (await (await fetch(`${es.url}/.well-known/jwks.json`)).json()) as { keys: Record<string, unknown>[] };
      expect(keys.keys).toHaveLength(1);
      expect(keys.keys[0]).not.toHaveProperty("d");
      expect(await handoffWith({ alg: "ES256", jwksUrl: `${es.url}/.well-known/jwks.json` }, es.url)).toBe("cus_1001");
    } finally {
      await close(es.server);
    }
  });
});
