import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "./app.ts";
import { InMemoryProjectStore } from "./projects.ts";

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const app = createApp(
    { HOST: "127.0.0.1", ALLOWED_HOSTS: undefined },
    new InMemoryProjectStore([{ id: "p1", slug: "demo", name: "Demo Shop" }]),
  );
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe("gateway", () => {
  it("reports health", async () => {
    const res = await fetch(`${baseUrl}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "ok" });
  });

  it("serves a project's MCP endpoint over Streamable HTTP", async () => {
    const client = new Client({ name: "test-client", version: "0.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp/demo`)));

    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["gateway_status"]);

    const result = await client.callTool({ name: "gateway_status", arguments: {} });
    expect(JSON.stringify(result.content)).toContain('\\"status\\":\\"ok\\"');
    await client.close();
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
