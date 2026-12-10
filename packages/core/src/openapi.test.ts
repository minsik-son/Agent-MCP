import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { generateTools, parseSpec, SpecError } from "./openapi.ts";

const shopYaml = readFileSync(new URL("./fixtures/shop.yaml", import.meta.url), "utf8");

describe("parseSpec", () => {
  it("reads YAML and picks up title and server URL", () => {
    const spec = parseSpec(shopYaml);
    expect(spec).toMatchObject({
      format: "yaml",
      title: "Maple Shop API",
      specVersion: "3.0.3",
      serverUrl: "https://api.mapleshop.example/v1",
    });
  });

  it("reads JSON", () => {
    const spec = parseSpec(JSON.stringify({ openapi: "3.1.0", info: { title: "x" }, paths: {} }));
    expect(spec.format).toBe("json");
  });

  it("rejects Swagger 2.0 and non-OpenAPI input with a clear message", () => {
    expect(() => parseSpec('{"swagger":"2.0","paths":{}}')).toThrow(/Swagger 2.0/);
    expect(() => parseSpec("hello: world")).toThrow(SpecError);
    expect(() => parseSpec("{not json")).toThrow(/Could not read/);
    expect(() => parseSpec("  ")).toThrow(/empty/);
  });
});

describe("generateTools", () => {
  const { tools, warnings } = generateTools(parseSpec(shopYaml).doc);
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));

  it("creates one tool per operation with sanitized, unique names", () => {
    expect(tools.map((t) => t.name)).toEqual([
      "listOrders",
      "createOrder",
      "get_orders_orderId",
      "cancel_order",
      "listCategories",
    ]);
  });

  it("gives each tool a stable operation key (B-07)", () => {
    expect(tools.map((t) => t.operationKey)).toEqual([
      "op:listOrders",
      "op:createOrder",
      "GET /orders/{orderId}",
      "op:cancel order!",
      "op:listCategories",
    ]);
  });

  it("marks GET as read and everything else as write", () => {
    expect(byName.listOrders?.access).toBe("read");
    expect(byName.createOrder?.access).toBe("write");
    expect(byName.cancel_order?.access).toBe("write");
  });

  it("builds the input schema from parameters, resolving $refs", () => {
    expect(byName.listOrders?.description).toBe(
      "List orders\n\nReturns the signed-in customer's orders, newest first.",
    );
    expect(byName.listOrders?.inputSchema).toEqual({
      type: "object",
      properties: {
        limit: { type: "integer", default: 20, description: "Max results" },
        status: { type: "string", enum: ["pending", "shipped", "delivered"] },
      },
    });
  });

  it("inherits path-level parameters and marks path params required", () => {
    expect(byName.get_orders_orderId?.inputSchema).toEqual({
      type: "object",
      properties: { orderId: { type: "string" } },
      required: ["orderId"],
    });
    expect(byName.get_orders_orderId?.binding.params).toEqual([
      { arg: "orderId", name: "orderId", in: "path", required: true },
    ]);
  });

  it("puts the JSON request body under `body` with nested refs inlined", () => {
    const tool = byName.createOrder!;
    expect(tool.binding.body).toEqual({ arg: "body", contentType: "application/json", required: true });
    expect(tool.inputSchema.required).toEqual(["body"]);
    const body = (tool.inputSchema.properties as Record<string, any>).body;
    expect(body.properties.items.items).toEqual({
      type: "object",
      properties: { sku: { type: "string" }, quantity: { type: "integer", minimum: 1 } },
    });
  });

  it("skips cookie parameters with a warning", () => {
    expect(Object.keys((byName.cancel_order!.inputSchema.properties as object))).toEqual(["orderId", "X-Reason"]);
    expect(warnings.some((w) => w.includes('cookie parameter "session"'))).toBe(true);
  });
});

describe("operation keys", () => {
  it("keeps the key when only the path changes, and falls back on duplicate operationIds", () => {
    const v1 = generateTools({ openapi: "3.0.3", paths: { "/a/{id}": { get: { operationId: "getA" } } } });
    const v2 = generateTools({ openapi: "3.0.3", paths: { "/admin/a/{id}": { get: { operationId: "getA" } } } });
    expect(v1.tools[0]!.operationKey).toBe(v2.tools[0]!.operationKey);

    const dup = generateTools({
      openapi: "3.0.3",
      paths: { "/a": { get: { operationId: "same" } }, "/b": { get: { operationId: "same" } } },
    });
    expect(dup.tools.map((t) => t.operationKey)).toEqual(["op:same", "GET /b"]);
    expect(dup.warnings.some((w) => w.includes("used more than once"))).toBe(true);
  });
});

describe("forbidden header parameters (B-12)", () => {
  it("does not turn gateway-owned headers into tool arguments", () => {
    const { tools, warnings } = generateTools({
      openapi: "3.0.3",
      paths: {
        "/x": {
          get: {
            operationId: "x",
            parameters: [
              { name: "X-Forwarded-Proto", in: "header", schema: { type: "string" } },
              { name: "Authorization", in: "header", schema: { type: "string" } },
              { name: "Agent-Gate-Assertion", in: "header", schema: { type: "string" } },
              { name: "X-Locale", in: "header", schema: { type: "string" } },
            ],
          },
        },
      },
    });
    expect(Object.keys(tools[0]!.inputSchema.properties as object)).toEqual(["X-Locale"]);
    expect(warnings.filter((w) => w.includes("set by the gateway"))).toHaveLength(3);
  });
});

describe("size limits (B-04)", () => {
  // 12 levels deep, 4 branches per level: fully inlined this is tens of MB.
  function explodingSpec(): Record<string, unknown> {
    const schemas: Record<string, unknown> = { L12: { type: "string" } };
    for (let i = 11; i >= 0; i--) {
      schemas[`L${i}`] = {
        type: "object",
        properties: Object.fromEntries([0, 1, 2, 3].map((b) => [`p${b}`, { $ref: `#/components/schemas/L${i + 1}` }])),
      };
    }
    return {
      openapi: "3.0.3",
      paths: {
        "/x": {
          post: {
            operationId: "explode",
            requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/L0" } } } },
          },
        },
      },
      components: { schemas },
    };
  }

  it("caps schema expansion per tool", () => {
    const t = performance.now();
    const { tools, warnings } = generateTools(explodingSpec());
    expect(performance.now() - t).toBeLessThan(100);
    expect(JSON.stringify(tools[0]!.inputSchema).length).toBeLessThanOrEqual(64 * 1024);
    expect(warnings.some((w) => w.includes("POST /x"))).toBe(true);
  });

  it("rejects specs with more than 200 operations", () => {
    const paths = Object.fromEntries(
      Array.from({ length: 201 }, (_, i) => [`/r${i}`, { get: { responses: {} } }]),
    );
    expect(() => generateTools({ openapi: "3.0.3", paths })).toThrow(SpecError);
  });
});

describe("x-agent-gate-pii in response schemas", () => {
  it("turns marks into masking rules for the tool", () => {
    const { tools } = generateTools({
      openapi: "3.1.0",
      info: { title: "t", version: "1" },
      paths: {
        "/orders": {
          get: {
            operationId: "listOrders",
            responses: {
              "200": {
                content: { "application/json": { schema: { $ref: "#/components/schemas/OrderList" } } },
              },
            },
          },
        },
        "/ping": { get: { operationId: "ping", responses: { "204": { description: "ok" } } } },
      },
      components: {
        schemas: {
          OrderList: {
            type: "object",
            properties: { orders: { type: "array", items: { $ref: "#/components/schemas/Order" } } },
          },
          Order: {
            type: "object",
            properties: { tracking_number: { type: "string", "x-agent-gate-pii": "allow" } },
          },
        },
      },
    });
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(byName.listOrders?.piiRules).toEqual([{ path: "orders[*].tracking_number", action: "allow", source: "spec" }]);
    expect(byName.ping?.piiRules).toBeUndefined();
  });
});
