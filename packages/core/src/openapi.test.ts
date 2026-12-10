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
