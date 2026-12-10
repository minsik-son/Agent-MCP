import { describe, expect, it } from "vitest";
import { buildUpstreamRequest, ToolInputError } from "./request.ts";

const getOrder = {
  method: "GET",
  path: "/orders/{orderId}",
  binding: {
    params: [
      { arg: "orderId", name: "orderId", in: "path" as const, required: true },
      { arg: "expand", name: "expand", in: "query" as const, required: false },
      { arg: "Authorization", name: "Authorization", in: "header" as const, required: false },
      { arg: "X-Locale", name: "X-Locale", in: "header" as const, required: false },
    ],
  },
  inputSchema: {
    type: "object",
    properties: { orderId: { type: "string" }, expand: { type: "array", items: { type: "string" } }, Authorization: {}, "X-Locale": {} },
    required: ["orderId"],
  },
};

describe("buildUpstreamRequest", () => {
  it("fills path and query params and keeps the base path", () => {
    const req = buildUpstreamRequest("https://api.example.com/v1", getOrder, {
      orderId: "A 1/2",
      expand: ["items", "customer"],
    });
    expect(req.method).toBe("GET");
    expect(req.url).toBe("https://api.example.com/v1/orders/A%201%2F2?expand=items&expand=customer");
    expect(req.body).toBeUndefined();
  });

  it("drops headers an agent must not set", () => {
    const req = buildUpstreamRequest("https://api.example.com", getOrder, {
      orderId: "1",
      Authorization: "Bearer stolen",
      "X-Locale": "en-CA",
    });
    expect(req.headers.authorization).toBeUndefined();
    expect(req.headers["x-locale"]).toBe("en-CA");
  });

  it.each(["X-Forwarded-Proto", "Forwarded", "X-Real-IP", "Agent-Gate-Assertion", "Cookie", "Proxy-Authorization", "TE"])(
    "never forwards the %s header",
    (name) => {
      const req = buildUpstreamRequest(
        "https://api.example.com",
        {
          method: "GET",
          path: "/x",
          binding: { params: [{ arg: "h", name, in: "header", required: false }] },
          inputSchema: { type: "object", properties: { h: { type: "string" } } },
        },
        { h: "evil" },
      );
      expect(Object.keys(req.headers)).toEqual(["accept"]);
    },
  );

  it("rejects missing required arguments", () => {
    expect(() => buildUpstreamRequest("https://api.example.com", getOrder, {})).toThrow(ToolInputError);
  });

  it("rejects dot-segment path values", () => {
    expect(() => buildUpstreamRequest("https://api.example.com", getOrder, { orderId: ".." })).toThrow(ToolInputError);
  });

  it("sends the JSON body", () => {
    const req = buildUpstreamRequest(
      "https://api.example.com",
      {
        method: "POST",
        path: "/orders",
        binding: { params: [], body: { arg: "body", contentType: "application/json", required: true } },
        inputSchema: { type: "object", properties: { body: { type: "object" } }, required: ["body"] },
      },
      { body: { items: [{ sku: "A", quantity: 2 }] } },
    );
    expect(req.headers["content-type"]).toBe("application/json");
    expect(req.body).toBe('{"items":[{"sku":"A","quantity":2}]}');
  });

  describe("argument validation (B-13)", () => {
    const createOrder = {
      method: "POST",
      path: "/orders/{storeId}",
      binding: {
        params: [{ arg: "storeId", name: "storeId", in: "path" as const, required: true }],
        body: { arg: "body", contentType: "application/json", required: true },
      },
      inputSchema: {
        type: "object",
        properties: {
          storeId: { type: "integer" },
          body: {
            type: "object",
            properties: {
              sku: { type: "string", pattern: "^(a+)+$" },
              quantity: { type: "integer", minimum: 1 },
              note: { type: "string", nullable: true },
            },
            required: ["sku", "quantity"],
          },
        },
        required: ["storeId", "body"],
      },
    };
    const call = (args: Record<string, unknown>) => buildUpstreamRequest("https://api.example.com", createOrder, args);

    it("accepts arguments that match the schema", () => {
      expect(call({ storeId: 3, body: { sku: "A", quantity: 1, note: null } }).url).toBe("https://api.example.com/orders/3");
    });

    it("rejects an argument the schema does not list", () => {
      expect(() => call({ storeId: 3, body: { sku: "A", quantity: 1 }, admin: true })).toThrow(/Unknown argument "admin"/);
    });

    it("rejects a value of the wrong type", () => {
      expect(() => call({ storeId: "3", body: { sku: "A", quantity: 1 } })).toThrow(ToolInputError);
      expect(() => call({ storeId: 3, body: { sku: "A", quantity: "two" } })).toThrow(/body\.quantity/);
    });

    it("rejects a missing nested property", () => {
      expect(() => call({ storeId: 3, body: { sku: "A" } })).toThrow(/Missing required argument "body.quantity"/);
    });

    it("skips slow keywords such as a catastrophic pattern", () => {
      const started = performance.now();
      call({ storeId: 3, body: { sku: `${"a".repeat(40)}!`, quantity: 1 } });
      expect(performance.now() - started).toBeLessThan(500);
    });

    it("reports an unusable schema as a tool error", () => {
      const broken = { ...createOrder, inputSchema: { type: "object", properties: { x: { $ref: "#/nowhere" } } } };
      expect(() => buildUpstreamRequest("https://api.example.com", broken, { storeId: 1, body: {} })).toThrow(
        /input schema is invalid/,
      );
    });
  });
});
