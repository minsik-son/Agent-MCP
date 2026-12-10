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
        { method: "GET", path: "/x", binding: { params: [{ arg: "h", name, in: "header", required: false }] } },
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
      },
      { body: { items: [{ sku: "A", quantity: 2 }] } },
    );
    expect(req.headers["content-type"]).toBe("application/json");
    expect(req.body).toBe('{"items":[{"sku":"A","quantity":2}]}');
  });
});
