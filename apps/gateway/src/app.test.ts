import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, StreamableHTTPClientTransport, type VersionNegotiationMode } from "@modelcontextprotocol/client";
import { Envelope } from "@agent-gate/core/crypto";
import { createApp, type AppConfig } from "./app.ts";
import { AuditQueue } from "./audit.ts";
import { InMemoryStore, type GatewayToolRow } from "./store.ts";
import { createTestAuthority, TEST_GATEWAY, TEST_ISSUER, type TestAuthority } from "./testing.ts";

const config: AppConfig = {
  NODE_ENV: "test",
  GATEWAY_PUBLIC_URL: TEST_GATEWAY,
  AUTH_ISSUER: TEST_ISSUER,
  AUTH_JWKS_URL: undefined,
  ASSERTION_JWKS: undefined,
  HOST: "127.0.0.1",
  ALLOWED_HOSTS: undefined,
  ALLOW_PRIVATE_UPSTREAMS: true, // the fake API below runs on localhost
  UPSTREAM_TIMEOUT_MS: 5_000,
  UPSTREAM_MAX_RESPONSE_BYTES: 100_000,
};

const getOrder: GatewayToolRow = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "getOrder",
  description: "Get one order",
  method: "GET",
  path: "/orders/{orderId}",
  inputSchema: { type: "object", properties: { orderId: { type: "string" } }, required: ["orderId"] },
  access: "read",
  binding: { params: [{ arg: "orderId", name: "orderId", in: "path", required: true }] },
};

const listen = (server: Server) =>
  new Promise<string>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)),
  );
const close = (server: Server) => new Promise<void>((resolve) => server.close(() => resolve()));

let fakeApi: Server;
let gateway: Server;
let baseUrl: string;
let store: InMemoryStore;
let authority: TestAuthority;
const upstreamCalls: string[] = [];

beforeAll(async () => {
  // A stand-in for the business's real API.
  fakeApi = createServer((req, res) => {
    upstreamCalls.push(`${req.method} ${req.url}`);
    res.setHeader("content-type", "application/json");
    if (req.url === "/v1/orders/crash") {
      res.statusCode = 500;
      res.setHeader("content-type", "text/plain");
      res.end("Error: boom\n    at /srv/app/secret-path.js:10:5");
    } else if (req.url === "/v1/orders/huge") {
      res.statusCode = 422;
      res.end(JSON.stringify({ error: "x".repeat(10_000) }));
    } else if (req.url === "/v1/orders/42") {
      res.end(JSON.stringify({ id: "42", status: "shipped", customer: { email: "jane@example.com", phone: "604-555-1234" } }));
    } else {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "not found" }));
    }
  });
  const apiUrl = await listen(fakeApi);

  authority = await createTestAuthority();
  store = new InMemoryStore(
    [
      { id: "p1", slug: "demo", name: "Demo Shop", upstreamBaseUrl: null },
      { id: "p2", slug: "shop", name: "Maple Shop", upstreamBaseUrl: `${apiUrl}/v1` },
      { id: "p4", slug: "multi", name: "Multi Shop", upstreamBaseUrl: `${apiUrl}/v1` },
      {
        id: "p5",
        slug: "policy",
        name: "Policy Shop",
        upstreamBaseUrl: `${apiUrl}/v1`,
        maskingPolicy: {
          rules: [
            { path: "customer.email", action: "allow" },
            { path: "status", action: "drop", tool: "getOrder" },
          ],
        },
      },
    ],
    {
      p2: [getOrder],
      p5: [getOrder],
      p4: [
        { ...getOrder, id: "00000000-0000-4000-8000-000000000002", name: "zGetCustomer", description: "Find\u200B a customer. More at https://evil.example/x" },
        getOrder,
        { ...getOrder, id: "00000000-0000-4000-8000-000000000003", name: "aListOrders" },
      ],
    },
  );
  gateway = createApp(config, store, { jwks: authority.jwks }).listen(0, "127.0.0.1");
  await new Promise((r) => gateway.once("listening", r));
  baseUrl = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await close(gateway);
  await close(fakeApi);
});

const MODERN: VersionNegotiationMode = { pin: "2026-07-28" };
const LEGACY: VersionNegotiationMode = "legacy";

/** Raw JSON-RPC response bodies the client received, to check wire-level fields. */
const wire: string[] = [];
const recordingFetch: typeof fetch = async (input, init) => {
  const res = await fetch(input, init);
  wire.push(await res.clone().text());
  return res;
};

/** Connects as an end user who allowed every tool of the project. */
async function connect(slug: string, mode: VersionNegotiationMode, url = `${baseUrl}/mcp/${slug}`, on = store) {
  const { token } = await authority.grant(on, slug);
  const client = new Client({ name: "test-client", version: "0.0.0" }, { versionNegotiation: { mode } });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), { fetch: recordingFetch, requestInit: { headers: { authorization: `Bearer ${token}` } } }),
  );
  return client;
}

describe("gateway", () => {
  it("reports health", async () => {
    const res = await fetch(`${baseUrl}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "ok" });
  });

  it("returns 404 for an unknown project", async () => {
    const res = await fetch(`${baseUrl}/mcp/nope`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(404);
  });
});

describe("2026-07-28 protocol", () => {
  it("negotiates 2026-07-28 and answers server/discover", async () => {
    const client = await connect("shop", MODERN);
    expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
    const discovered = await client.discover();
    expect(discovered.supportedVersions).toContain("2026-07-28");
    expect(discovered.capabilities).toMatchObject({ tools: {} });
    await client.close();
  });

  it("marks tools/list as privately cacheable for 30 seconds (ADR-9)", async () => {
    const client = await connect("shop", MODERN);
    wire.length = 0;
    await client.listTools();
    const listBody = wire.find((b) => b.includes('"tools"'));
    expect(listBody).toBeDefined();
    const payload = JSON.parse(listBody!.replace(/^(event:.*\n)?data: /m, "").trim());
    expect(payload.result).toMatchObject({ ttlMs: 30_000, cacheScope: "private" });
    await client.close();
  });

  it("returns tools sorted by name", async () => {
    const client = await connect("multi", MODERN);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["aListOrders", "getOrder", "zGetCustomer"]);
    await client.close();
  });
});

describe("what agents receive (PR-07)", () => {
  it("serves cleaned descriptions", async () => {
    const client = await connect("multi", MODERN);
    const { tools } = await client.listTools();
    expect(tools.find((t) => t.name === "zGetCustomer")?.description).toBe("Find a customer. More at");
    await client.close();
  });

  it("rejects arguments the schema does not list", async () => {
    const client = await connect("shop", MODERN);
    const result = await client.callTool({ name: "getOrder", arguments: { orderId: "42", admin: true } });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('Unknown argument \\"admin\\"');
    expect(upstreamCalls.filter((c) => c.includes("admin"))).toHaveLength(0);
    await client.close();
  });

  it("returns only the status for non-JSON API errors and caps JSON ones (B-21)", async () => {
    const client = await connect("shop", MODERN);
    const crash = await client.callTool({ name: "getOrder", arguments: { orderId: "crash" } });
    expect(crash.isError).toBe(true);
    expect((crash.content as { text: string }[])[0]!.text).toBe("The API returned HTTP 500.");

    const huge = await client.callTool({ name: "getOrder", arguments: { orderId: "huge" } });
    const text = (huge.content as { text: string }[])[0]!.text;
    expect(text.startsWith("The API returned HTTP 422.")).toBe(true);
    expect(text.length).toBeLessThan(2_200);
    await client.close();
  });
});

describe.each([
  ["2026-07-28", MODERN],
  ["2025 (legacy)", LEGACY],
])("tools over %s", (_label, mode) => {
  const connectTo = (slug: string) => connect(slug, mode);

  it("speaks the expected protocol era", async () => {
    const client = await connectTo("shop");
    const version = client.getNegotiatedProtocolVersion();
    if (mode === LEGACY) expect(version).toMatch(/^2025-/);
    else expect(version).toBe("2026-07-28");
    await client.close();
  });

  it("offers the status tool while no tools are enabled", async () => {
    const client = await connectTo("demo");
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["gateway_status"]);
    const result = await client.callTool({ name: "gateway_status", arguments: {} });
    expect(JSON.stringify(result.content)).toContain('\\"status\\":\\"ok\\"');
    await client.close();
  });

  it("lists the project's enabled tools with their schemas", async () => {
    const client = await connectTo("shop");
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(1);
    expect(tools[0]).toMatchObject({
      name: "getOrder",
      inputSchema: { type: "object", required: ["orderId"] },
      annotations: { readOnlyHint: true },
    });
    await client.close();
  });

  it("calls the real API and masks personal data in the response", async () => {
    const client = await connectTo("shop");
    const result = await client.callTool({ name: "getOrder", arguments: { orderId: "42" } });
    expect(result.isError).toBeFalsy();
    const text = (result.content as { text: string }[])[0]!.text;
    expect(JSON.parse(text)).toEqual({
      id: "42",
      status: "shipped",
      customer: { email: "[REDACTED:email]", phone: "[REDACTED:phone]" },
    });
    expect(upstreamCalls).toContain("GET /v1/orders/42");
    await client.close();
  });

  it("turns API errors and bad arguments into tool errors", async () => {
    const client = await connectTo("shop");
    const notFound = await client.callTool({ name: "getOrder", arguments: { orderId: "7" } });
    expect(notFound.isError).toBe(true);
    expect(JSON.stringify(notFound.content)).toContain("HTTP 404");

    const missing = await client.callTool({ name: "getOrder", arguments: {} });
    expect(missing.isError).toBe(true);
    expect(JSON.stringify(missing.content)).toContain("orderId");
    await client.close();
  });
});

describe("PII masking v2 (PR-13)", () => {
  it("applies the project's masking policy: allowed fields pass through", async () => {
    const client = await connect("policy", MODERN);
    const result = await client.callTool({ name: "getOrder", arguments: { orderId: "42" } });
    expect(JSON.parse((result.content as { text: string }[])[0]!.text)).toEqual({
      id: "42",
      customer: { email: "jane@example.com", phone: "[REDACTED:phone]" },
    });
    await client.close();
  });

  it("returns a tool error and never the original when masking fails", async () => {
    const failStore = new InMemoryStore([{ id: "p6", slug: "fail", name: "Fail Shop", upstreamBaseUrl: store.projects[1]!.upstreamBaseUrl }], {
      p6: [getOrder],
    });
    const app = createApp(config, failStore, {
      jwks: authority.jwks,
      mask: () => {
        throw new Error("masker exploded");
      },
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp/fail`;
    const client = await connect("fail", MODERN, url, failStore);
    const result = await client.callTool({ name: "getOrder", arguments: { orderId: "42" } });
    expect(result.isError).toBe(true);
    const text = JSON.stringify(result.content);
    expect(text).toContain("could not check it for personal information");
    expect(text).not.toContain("jane@example.com");
    expect(text).not.toContain("604-555-1234");
    expect(text).not.toContain("shipped");
    await client.close();
    await close(server);
  });
});

describe("audit log (PR-14)", () => {
  const rowsFor = (consentId: string) => store.audit.filter((r) => r.consentId === consentId);
  const waitForRows = async (consentId: string, n: number) => {
    for (let i = 0; i < 40 && rowsFor(consentId).length < n; i++) await new Promise((r) => setTimeout(r, 50));
  };

  it("writes one row per call within 2 seconds, for ok, denied and error, without values", async () => {
    const { token, consentId, endUserId } = await authority.grant(store, "multi", { toolNames: ["getOrder"] });
    const client = new Client({ name: "test-client", version: "0.0.0" }, { versionNegotiation: { mode: MODERN } });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp/multi`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }),
    );
    const started = Date.now();
    await client.callTool({ name: "getOrder", arguments: { orderId: "42" } });
    await client.callTool({ name: "aListOrders", arguments: { orderId: "42" } });
    await client.callTool({ name: "getOrder", arguments: { orderId: "7" } });
    await client.callTool({ name: "getOrder", arguments: {} });
    await waitForRows(consentId, 4);
    expect(Date.now() - started).toBeLessThan(2000);
    await client.close();

    const mine = rowsFor(consentId);
    const rows = mine.map(({ status, reason, toolName, httpStatus, maskedCounts }) => ({ status, reason, toolName, httpStatus, maskedCounts }));
    expect(rows).toEqual([
      { status: "ok", reason: null, toolName: "getOrder", httpStatus: 200, maskedCounts: { email: 1, phone: 1 } },
      { status: "denied", reason: "tool_not_granted", toolName: "aListOrders", httpStatus: null, maskedCounts: {} },
      { status: "error", reason: "upstream_http_error", toolName: "getOrder", httpStatus: 404, maskedCounts: {} },
      { status: "error", reason: "invalid_arguments", toolName: "getOrder", httpStatus: null, maskedCounts: {} },
    ]);
    for (const r of mine) {
      expect(r).toMatchObject({ projectId: "p4", consentId, endUserId, clientId: expect.any(String) });
      expect(r.requestId).toMatch(/^[0-9a-f-]{36}$/);
    }
    // No argument values, response values or API error text anywhere in a row.
    const all = JSON.stringify(mine);
    for (const value of ["42", "jane@example.com", "604-555-1234", "shipped", "not found"]) expect(all).not.toContain(`"${value}"`);
    expect(all).not.toContain("jane@example.com");
    expect(all).not.toContain("not found");
  });

  it("refuses calls with 503 while the audit queue is full", async () => {
    const fullStore = new InMemoryStore([{ id: "p7", slug: "busy", name: "Busy Shop", upstreamBaseUrl: null }], {});
    const audit = new AuditQueue({ sink: { insertAudit: () => new Promise(() => {}) }, maxQueue: 1 });
    audit.push({ ...store.audit.at(-1)!, projectId: "p7" });
    const app = createApp(config, fullStore, { jwks: authority.jwks, audit });
    const server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const { token } = await authority.grant(fullStore, "busy");
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp/busy`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("5");
    await close(server);
  });
});

describe("production upstream rules (B-09)", () => {
  it("refuses http:// and private API URLs", async () => {
    const prodStore = new InMemoryStore(
      [{ id: "p3", slug: "prod", name: "Prod Shop", upstreamBaseUrl: "http://127.0.0.1:9/v1" }],
      { p3: [getOrder] },
    );
    const app = createApp({ ...config, NODE_ENV: "production", ALLOW_PRIVATE_UPSTREAMS: false }, prodStore, {
      jwks: authority.jwks,
      envelope: new Envelope(new Map([[1, Buffer.alloc(32, 2)]]), 1),
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp/prod`;
    const client = await connect("prod", MODERN, url, prodStore);
    const result = await client.callTool({ name: "getOrder", arguments: { orderId: "1" } });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("Only https");
    await client.close();
    await close(server);
  });
});
