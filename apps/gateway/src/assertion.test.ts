/** The user assertion and subject-bound parameters (PR-12, ADR-2, ADR-14, B-02). */
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Envelope } from "@agent-gate/core/crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createRemoteJWKSet, decodeProtectedHeader, exportJWK, generateKeyPair, jwtVerify } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, type AppConfig } from "./app.ts";
import { ASSERTION_TYP, createAssertionSigner } from "./assertion.ts";
import { InMemoryStore, type GatewayToolRow } from "./store.ts";
import { createTestAuthority, TEST_GATEWAY, TEST_ISSUER, type TestAuthority } from "./testing.ts";

const listMyOrders: GatewayToolRow = {
  id: "00000000-0000-4000-8000-0000000000c1",
  name: "list_my_orders",
  description: "List the signed-in customer's orders",
  method: "GET",
  path: "/customers/{customerId}/orders",
  inputSchema: {
    type: "object",
    properties: { customerId: { type: "string" }, status: { type: "string" } },
    required: ["customerId"],
    additionalProperties: false,
  },
  access: "read",
  binding: {
    params: [
      { arg: "customerId", name: "customerId", in: "path", required: true },
      { arg: "status", name: "status", in: "query", required: false },
    ],
  },
  boundParams: [{ arg: "customerId", bound: "subject" }],
};

const envelope = new Envelope(new Map([[1, Buffer.alloc(32, 5)]]), 1);
let api: Server;
let gateway: Server;
let base: string;
let apiOrigin: string;
let store: InMemoryStore;
let authority: TestAuthority;
const received: { url: string; headers: IncomingHttpHeaders }[] = [];

beforeAll(async () => {
  api = createServer((req, res) => {
    received.push({ url: req.url!, headers: req.headers });
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ orders: [] }));
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  apiOrigin = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;

  authority = await createTestAuthority();
  store = new InMemoryStore(
    [
      { id: "pb", slug: "bearer", name: "Bearer Shop", upstreamBaseUrl: `${apiOrigin}/v1`, upstreamAuthMode: "assertion_bearer" },
      { id: "ph", slug: "header", name: "Header Shop", upstreamBaseUrl: `${apiOrigin}/v1`, upstreamAuthMode: "assertion_header" },
    ],
    { pb: [listMyOrders], ph: [listMyOrders] },
  );
  // What apps/auth stores when the business saves an API key header in the console.
  const seal = (name: string, value: string) => ({ name, ...envelope.seal(value, { projectId: "ph", kind: "upstream_header", name }) });
  store.headers.set("ph", [seal("x-api-key", "sk_live_123"), seal("agent-gate-assertion", "forged"), seal("host", "evil.example")]);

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
  gateway = createApp(config, store, { jwks: authority.jwks, envelope }).listen(0, "127.0.0.1");
  await new Promise((r) => gateway.once("listening", r));
  base = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => gateway.close(() => r()));
  await new Promise<void>((r) => api.close(() => r()));
});

async function connect(slug: string) {
  const grant = await authority.grant(store, slug);
  const client = new Client({ name: "test-client", version: "0.0.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp/${slug}`), { requestInit: { headers: { authorization: `Bearer ${grant.token}` } } }));
  return { client, ...grant, subject: store.consents.get(grant.consentId)!.externalSubject };
}

/** What the business's middleware does: verify with our published JWKS. */
async function verifyAsBusiness(jwt: string) {
  const jwks = createRemoteJWKSet(new URL(`${base}/.well-known/jwks.json`));
  return jwtVerify(jwt, jwks, { issuer: TEST_GATEWAY, audience: apiOrigin, algorithms: ["ES256"], typ: ASSERTION_TYP });
}

describe("user assertion (ADR-2)", () => {
  it("is verifiable with the gateway's JWKS and names the user, audience and call", async () => {
    const { client, subject, consentId } = await connect("bearer");
    received.length = 0;
    const result = await client.callTool({ name: "list_my_orders", arguments: { status: "open" } });
    expect(result.isError).toBeFalsy();
    const auth = received[0]!.headers.authorization!;
    expect(auth.startsWith("Bearer ")).toBe(true);
    const { payload, protectedHeader } = await verifyAsBusiness(auth.slice(7));
    expect(protectedHeader).toMatchObject({ alg: "ES256", typ: "agent-gate+jwt" });
    expect(payload).toMatchObject({ sub: subject, aud: apiOrigin, client_id: "test-client", project: "bearer", tool: "list_my_orders", consent_id: consentId });
    expect(payload.exp! - payload.iat!).toBeLessThanOrEqual(60);
    expect(typeof payload.jti).toBe("string");
    await client.close();
  });

  it("publishes only public keys", async () => {
    const jwks = (await (await fetch(`${base}/.well-known/jwks.json`)).json()) as { keys: Record<string, unknown>[] };
    expect(jwks.keys.length).toBeGreaterThan(0);
    for (const k of jwks.keys) expect(k.d).toBeUndefined();
  });

  it("sends the static header decrypted in assertion_header mode, never ones the gateway controls", async () => {
    const { client, subject } = await connect("header");
    received.length = 0;
    await client.callTool({ name: "list_my_orders", arguments: {} });
    const headers = received[0]!.headers;
    expect(headers["x-api-key"]).toBe("sk_live_123");
    expect(headers.host).toBe(new URL(apiOrigin).host);
    expect(headers.authorization).toBeUndefined();
    const { payload } = await verifyAsBusiness(String(headers["agent-gate-assertion"]));
    expect(payload.sub).toBe(subject);
    await client.close();
  });
});

describe("subject-bound parameters (ADR-14)", () => {
  it("hides the bound argument from tools/list", async () => {
    const { client } = await connect("bearer");
    const { tools } = await client.listTools();
    expect(tools[0]!.inputSchema.properties).toEqual({ status: { type: "string" } });
    expect(tools[0]!.inputSchema.required).toBeUndefined();
    await client.close();
  });

  it("puts the user's external subject in the request whatever the agent sends", async () => {
    const { client, subject } = await connect("bearer");
    received.length = 0;
    await client.callTool({ name: "list_my_orders", arguments: { customerId: "someone-else", status: "open" } });
    expect(received[0]!.url).toBe(`/v1/customers/${encodeURIComponent(subject)}/orders?status=open`);
    await client.close();
  });
});

describe("assertion keys", () => {
  it("signs with the first key of ASSERTION_JWKS and publishes both", async () => {
    const jwk = async (kid: string) => ({ ...(await exportJWK((await generateKeyPair("ES256", { extractable: true })).privateKey)), kid });
    const signer = await createAssertionSigner("https://mcp.example", JSON.stringify({ keys: [await jwk("current"), await jwk("next")] }));
    expect(signer.publicJwks.keys.map((k) => k.kid)).toEqual(["current", "next"]);
    const jwt = await signer.sign({ audience: "https://api.example", subject: "c1", clientId: "x", project: "p", tool: "t", consentId: "c", requestId: "r" });
    expect(decodeProtectedHeader(jwt).kid).toBe("current");
    await expect(createAssertionSigner("https://mcp.example", '{"keys":[{"kty":"RSA","kid":"a"}]}')).rejects.toThrow("EC P-256");
  });
});
