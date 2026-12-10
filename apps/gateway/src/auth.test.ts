/** Gateway authentication and consent enforcement (PR-11, B-01). */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, type AppConfig } from "./app.ts";
import { InMemoryStore, type GatewayToolRow } from "./store.ts";
import { createTestAuthority, TEST_GATEWAY, TEST_ISSUER, type TestAuthority } from "./testing.ts";

const tool = (id: string, name: string, access: "read" | "write" = "read"): GatewayToolRow => ({
  id: `00000000-0000-4000-8000-0000000000${id}`,
  name,
  description: name,
  method: access === "read" ? "GET" : "POST",
  path: `/${name}`,
  inputSchema: { type: "object", properties: {} },
  access,
  binding: { params: [] },
});

const listOrders = tool("a1", "list_orders");
const getProfile = tool("a2", "get_profile");
const cancelOrder = tool("a3", "cancel_order", "write");

let api: Server;
let gateway: Server;
let base: string;
let store: InMemoryStore;
let authority: TestAuthority;
let clock = Date.now();
const upstreamCalls: string[] = [];

beforeAll(async () => {
  api = createServer((req, res) => {
    upstreamCalls.push(`${req.method} ${req.url}`);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  const apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;

  authority = await createTestAuthority();
  store = new InMemoryStore(
    [
      { id: "pa", slug: "alpha", name: "Alpha Shop", upstreamBaseUrl: apiUrl },
      { id: "pb", slug: "beta", name: "Beta Shop", upstreamBaseUrl: apiUrl },
    ],
    { pa: [listOrders, getProfile, cancelOrder], pb: [tool("b1", "list_orders")] },
  );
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
  };
  gateway = createApp(config, store, { jwks: authority.jwks, now: () => clock }).listen(0, "127.0.0.1");
  await new Promise((r) => gateway.once("listening", r));
  base = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => gateway.close(() => r()));
  await new Promise<void>((r) => api.close(() => r()));
});

/** A raw MCP request, to see status codes and headers. */
const rpc = (slug: string, token?: string) =>
  fetch(`${base}/mcp/${slug}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });

async function connect(slug: string, token: string) {
  const client = new Client({ name: "test-client", version: "0.0.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp/${slug}`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  return client;
}

describe("discovery (D-2)", () => {
  it("answers a request without a token with 401 and the metadata URL", async () => {
    const res = await rpc("alpha");
    expect(res.status).toBe(401);
    const header = res.headers.get("www-authenticate")!;
    expect(header).toContain(`resource_metadata="${TEST_GATEWAY}/.well-known/oauth-protected-resource/mcp/alpha"`);
    expect(header).toContain('scope="tools.read"');
    expect(header).not.toContain("error=");
  });

  it("publishes Protected Resource Metadata whose resource is the MCP URL", async () => {
    const res = await fetch(`${base}/.well-known/oauth-protected-resource/mcp/alpha`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      resource: `${TEST_GATEWAY}/mcp/alpha`,
      authorization_servers: [TEST_ISSUER],
      scopes_supported: ["tools.read", "tools.write"],
      bearer_methods_supported: ["header"],
      resource_name: "Alpha Shop",
    });
    expect((await fetch(`${base}/.well-known/oauth-protected-resource/mcp/nope`)).status).toBe(404);
  });
});

describe("access tokens (B-01)", () => {
  it("rejects a token for project A on project B", async () => {
    const { token } = await authority.grant(store, "alpha");
    expect((await rpc("alpha", token)).status).toBe(200);
    const res = await rpc("beta", token);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain('error="invalid_token"');
  });

  it("rejects a consent from another project even when the audience matches", async () => {
    const { consentId, endUserId } = await authority.grant(store, "alpha");
    const forged = await authority.sign({ sub: endUserId, client_id: "c", scope: "tools.read", consent_id: consentId }, { aud: `${TEST_GATEWAY}/mcp/beta` });
    expect((await rpc("beta", forged)).status).toBe(401);
  });

  it("rejects expired, foreign, wrongly typed and garbage tokens", async () => {
    const { consentId, endUserId } = await authority.grant(store, "alpha");
    const claims = { sub: endUserId, client_id: "c", scope: "tools.read", consent_id: consentId };
    const aud = `${TEST_GATEWAY}/mcp/alpha`;
    for (const token of [
      await authority.sign(claims, { aud, expiresIn: "-1m" }),
      await authority.sign(claims, { aud, iss: "https://evil.example" }),
      await authority.sign(claims, { aud, typ: "JWT" }), // e.g. an ID token
      await authority.sign({ ...claims, sub: "someone-else" }, { aud }),
      "not-a-jwt",
    ]) {
      expect((await rpc("alpha", token)).status).toBe(401);
    }
  });

  it("answers 403 insufficient_scope without tools.read", async () => {
    const { token } = await authority.grant(store, "alpha", { scope: "openid" });
    const res = await rpc("alpha", token);
    expect(res.status).toBe(403);
    expect(res.headers.get("www-authenticate")).toContain('error="insufficient_scope"');
  });
});

describe("consent enforcement (ADR-4)", () => {
  it("lists only the read tools the user allowed", async () => {
    const { token } = await authority.grant(store, "alpha", { toolNames: ["list_orders", "cancel_order"] });
    const client = await connect("alpha", token);
    const { tools } = await client.listTools();
    // get_profile was not allowed; cancel_order is a write tool (needs per-call approval, PR-21).
    expect(tools.map((t) => t.name)).toEqual(["list_orders"]);
    await client.close();
  });

  it("turns a call to a tool the user did not allow into a tool error, without calling the API", async () => {
    const { token } = await authority.grant(store, "alpha", { toolNames: ["list_orders"] });
    const client = await connect("alpha", token);
    upstreamCalls.length = 0;
    const result = await client.callTool({ name: "get_profile", arguments: {} });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("You have not allowed this assistant");
    expect(upstreamCalls).toEqual([]);
    const ok = await client.callTool({ name: "list_orders", arguments: {} });
    expect(ok.isError).toBeFalsy();
    expect(upstreamCalls).toEqual(["GET /list_orders"]);
    await client.close();
  });

  it("stops honouring a revoked consent within 31 seconds", async () => {
    const { token, consentId } = await authority.grant(store, "alpha");
    expect((await rpc("alpha", token)).status).toBe(200);
    store.consents.get(consentId)!.status = "revoked";
    // Still cached for up to 30 seconds (documented, ADR-5)…
    clock += 10_000;
    expect((await rpc("alpha", token)).status).toBe(200);
    // …and refused once the cache entry expires.
    clock += 21_000;
    expect((await rpc("alpha", token)).status).toBe(401);
  });

  it("makes no database read when the caches are warm", async () => {
    const { token } = await authority.grant(store, "alpha");
    expect((await rpc("alpha", token)).status).toBe(200);
    const before = { ...store.reads };
    expect((await rpc("alpha", token)).status).toBe(200);
    expect(store.reads).toEqual(before);
  });
});
