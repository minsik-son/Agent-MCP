/** Per-call approval for write tools (PR-21, ADR-8). */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, type AppConfig } from "./app.ts";
import { ApprovalError, argsHash, canonicalJson } from "./approval.ts";
import { InMemoryStore, type GatewayToolRow } from "./store.ts";
import { createTestAuthority, TEST_GATEWAY, TEST_ISSUER, type TestAuthority } from "./testing.ts";

const listOrders: GatewayToolRow = {
  id: "00000000-0000-4000-8000-0000000000c1",
  name: "list_orders",
  description: "List orders",
  method: "GET",
  path: "/orders",
  inputSchema: { type: "object", properties: {} },
  access: "read",
  binding: { params: [] },
};
const cancelOrder: GatewayToolRow = {
  id: "00000000-0000-4000-8000-0000000000c2",
  name: "cancel_order",
  description: "Cancel an order",
  method: "POST",
  path: "/orders/{order_id}/cancel",
  inputSchema: {
    type: "object",
    properties: { order_id: { type: "string" }, reason: { type: "string" } },
    required: ["order_id"],
  },
  access: "write",
  binding: {
    params: [
      { arg: "order_id", name: "order_id", in: "path", required: true },
      { arg: "reason", name: "reason", in: "query", required: false },
    ],
  },
};

let api: Server;
let gateway: Server;
let app: ReturnType<typeof createApp>;
let base: string;
let store: InMemoryStore;
let authority: TestAuthority;
const upstreamCalls: { line: string; idempotencyKey: string | undefined }[] = [];
const WRITE = "tools.read tools.write";

beforeAll(async () => {
  api = createServer((req, res) => {
    upstreamCalls.push({ line: `${req.method} ${req.url}`, idempotencyKey: req.headers["idempotency-key"] as string | undefined });
    req.resume();
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  const apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;

  authority = await createTestAuthority();
  store = new InMemoryStore([{ id: "pw", slug: "writer", name: "Writer Shop", upstreamBaseUrl: apiUrl }], { pw: [listOrders, cancelOrder] });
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
  app = createApp(config, store, { jwks: authority.jwks });
  gateway = app.listen(0, "127.0.0.1");
  await new Promise((r) => gateway.once("listening", r));
  base = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => gateway.close(() => r()));
  await new Promise<void>((r) => api.close(() => r()));
});

const approvalIdFrom = (url: string) => {
  const m = url.match(/\/approve\/([0-9a-f-]{36})$/);
  if (!m) throw new Error(`not an approval URL: ${url}`);
  return m[1]!;
};

type Answer = "accept" | "decline";

/** A 2026-07-28 client. With `onApproval`, it declares URL elicitation and answers approval requests. */
async function connect(token: string, onApproval?: (url: string) => Answer) {
  const client = new Client(
    { name: "test-client", version: "0.0.0" },
    {
      versionNegotiation: { mode: { pin: "2026-07-28" } },
      capabilities: onApproval ? { elicitation: { url: {} } } : {},
    },
  );
  const seen: string[] = [];
  if (onApproval) {
    client.setRequestHandler("elicitation/create", async (request) => {
      const params = request.params as { mode?: string; url?: string };
      if (params.mode !== "url" || !params.url) return { action: "decline" };
      seen.push(params.url);
      return { action: onApproval(params.url) };
    });
  }
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp/writer`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  return { client, seen };
}

/** A 2025-era client: no input_required, so the link must come back in a tool error. */
async function connectLegacy(token: string) {
  const client = new Client({ name: "legacy-client", version: "0.0.0" }, { versionNegotiation: { mode: "legacy" } });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp/writer`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  return client;
}

const text = (r: { content?: unknown }) => JSON.stringify(r.content);
const auditFor = async (consentId: string) => {
  await app.audit.flush();
  return store.audit.filter((a) => a.consentId === consentId);
};

describe("approval hashing", () => {
  it("hashes the same arguments to the same value whatever the key order", () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { y: 1, x: 2 }], c: null } })).toBe('{"a":{"c":null,"d":[2,{"x":2,"y":1}]},"b":1}');
    expect(argsHash(cancelOrder, { order_id: "A1", reason: "late" })).toBe(argsHash(cancelOrder, { reason: "late", order_id: "A1" }));
    expect(argsHash(cancelOrder, { order_id: "A1" })).not.toBe(argsHash(cancelOrder, { order_id: "A2" }));
    expect(argsHash(cancelOrder, { order_id: "A1" })).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("write tools (ADR-8)", () => {
  it("lists write tools only when the token and the consent both carry tools.write", async () => {
    const readOnly = await authority.grant(store, "writer");
    const a = await connect(readOnly.token);
    expect((await a.client.listTools()).tools.map((t) => t.name)).toEqual(["list_orders"]);
    await a.client.close();

    const write = await authority.grant(store, "writer", { scope: WRITE });
    const b = await connect(write.token);
    expect((await b.client.listTools()).tools.map((t) => t.name)).toEqual(["cancel_order", "list_orders"]);
    await b.client.close();
  });

  it("runs a write call once, after the user approves it through a URL", async () => {
    const { token, consentId } = await authority.grant(store, "writer", { scope: WRITE });
    const { client, seen } = await connect(token, (url) => {
      store.decideApproval(approvalIdFrom(url), true);
      return "accept";
    });
    upstreamCalls.length = 0;
    const result = await client.callTool({ name: "cancel_order", arguments: { order_id: "A1", reason: "late" } });
    expect(result.isError).toBeFalsy();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(new RegExp(`^${TEST_ISSUER}/connections/approve/`));
    const id = approvalIdFrom(seen[0]!);
    expect(upstreamCalls).toEqual([{ line: "POST /orders/A1/cancel?reason=late", idempotencyKey: id }]);

    // The stored arguments are sealed, never plain text.
    const row = store.approvals.find((a) => a.id === id)!;
    expect(JSON.stringify(row.sealedArgs)).not.toContain("late");

    const audit = await auditFor(consentId);
    expect(audit.map((a) => [a.status, a.reason])).toEqual([
      ["denied", "approval_required"],
      ["ok", null],
    ]);
    await client.close();
  });

  it("needs a new approval for every call, and for changed arguments", async () => {
    const { token } = await authority.grant(store, "writer", { scope: WRITE });
    let approve = true;
    const { client, seen } = await connect(token, (url) => {
      if (approve) store.decideApproval(approvalIdFrom(url), true);
      return "accept";
    });
    upstreamCalls.length = 0;
    expect((await client.callTool({ name: "cancel_order", arguments: { order_id: "B1" } })).isError).toBeFalsy();
    expect((await client.callTool({ name: "cancel_order", arguments: { order_id: "B1" } })).isError).toBeFalsy();
    expect(seen).toHaveLength(2);
    expect(new Set(upstreamCalls.map((c) => c.idempotencyKey)).size).toBe(2);

    // Approving B1 never covers B2.
    approve = false;
    const other = await client.callTool({ name: "cancel_order", arguments: { order_id: "B2" } });
    expect(other.isError).toBe(true);
    expect(text(other)).toContain("/approve/");
    expect(upstreamCalls).toHaveLength(2);
    await client.close();
  });

  it("does not run when the user declines", async () => {
    const { token, consentId } = await authority.grant(store, "writer", { scope: WRITE });
    const { client } = await connect(token, () => "decline");
    upstreamCalls.length = 0;
    const result = await client.callTool({ name: "cancel_order", arguments: { order_id: "C1" } });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("did not approve");
    expect(upstreamCalls).toEqual([]);
    expect((await auditFor(consentId)).at(-1)?.reason).toBe("approval_declined");
    await client.close();
  });

  it("ignores an approval that has expired", async () => {
    const { token } = await authority.grant(store, "writer", { scope: WRITE });
    const { client } = await connect(token, (url) => {
      const id = approvalIdFrom(url);
      store.decideApproval(id, true);
      store.approvals.find((a) => a.id === id)!.expiresAt = Date.now() - 1;
      return "accept";
    });
    upstreamCalls.length = 0;
    const result = await client.callTool({ name: "cancel_order", arguments: { order_id: "D1" } });
    expect(result.isError).toBe(true);
    expect(upstreamCalls).toEqual([]);
    await client.close();
  });

  it("gives a client without URL elicitation the link, and runs the call once approved", async () => {
    const { token, consentId } = await authority.grant(store, "writer", { scope: WRITE });
    const client = await connectLegacy(token);
    upstreamCalls.length = 0;
    const first = await client.callTool({ name: "cancel_order", arguments: { order_id: "E1" } });
    expect(first.isError).toBe(true);
    const url = text(first).match(/https:\/\/auth\.test\/connections\/approve\/[0-9a-f-]{36}/)?.[0];
    expect(url).toBeDefined();
    expect(upstreamCalls).toEqual([]);

    // Calling again before approving reuses the same pending approval.
    const again = await client.callTool({ name: "cancel_order", arguments: { order_id: "E1" } });
    expect(text(again)).toContain(url!);

    store.decideApproval(approvalIdFrom(url!), true);
    const done = await client.callTool({ name: "cancel_order", arguments: { order_id: "E1" } });
    expect(done.isError).toBeFalsy();
    expect(upstreamCalls).toEqual([{ line: "POST /orders/E1/cancel", idempotencyKey: approvalIdFrom(url!) }]);
    expect((await auditFor(consentId)).map((a) => a.reason)).toEqual(["approval_required", "approval_required", null]);
    await client.close();
  });

  it("refuses a write tool when the consent lacks tools.write, without asking for approval", async () => {
    const { token, consentId } = await authority.grant(store, "writer", { scope: WRITE });
    // The token asks for tools.write, but the user only consented to reading.
    store.consents.get(consentId)!.scopes = ["tools.read"];
    const { client, seen } = await connect(token, () => "accept");
    upstreamCalls.length = 0;
    const result = await client.callTool({ name: "cancel_order", arguments: { order_id: "F1" } });
    expect(result.isError).toBe(true);
    expect(seen).toEqual([]);
    expect(upstreamCalls).toEqual([]);
    await client.close();
  });

  it("caps pending approvals per consent", async () => {
    const { token, consentId } = await authority.grant(store, "writer", { scope: WRITE });
    const client = await connectLegacy(token);
    // The in-memory store has no cap; the Supabase RPC enforces 20. Simulate the RPC error.
    const original = store.requestApproval.bind(store);
    store.requestApproval = async () => {
      throw new ApprovalError("too_many_pending");
    };
    try {
      const result = await client.callTool({ name: "cancel_order", arguments: { order_id: "G1" } });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain("Too many actions");
      expect((await auditFor(consentId)).at(-1)?.reason).toBe("approval_limit");
    } finally {
      store.requestApproval = original;
      await client.close();
    }
  });
});
