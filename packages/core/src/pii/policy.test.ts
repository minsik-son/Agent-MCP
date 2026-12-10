import { describe, expect, it } from "vitest";
import {
  FIELD_MASK,
  maskPii,
  parseMaskingPolicy,
  PiiMaskingError,
  piiRulesFromSchema,
  PolicyError,
  rulePathError,
  type MaskingPolicy,
} from "./index.ts";

const response = {
  orders: [
    { id: 1, tracking_number: "1Z999", customer: { email: "a@b.co", phone: "604-555-1234", note: "call 604-555-0000" } },
    { id: 2, tracking_number: "1Z998", customer: { email: "c@d.co", phone: "778-555-1234", note: "" } },
  ],
};

describe("masking policy", () => {
  it("allows a field: it passes through unchanged", () => {
    const policy: MaskingPolicy = { rules: [{ path: "orders[*].customer.email", action: "allow" }] };
    const { value, counts } = maskPii(response, { policy });
    expect(value.orders[0]!.customer.email).toBe("a@b.co");
    expect(value.orders[1]!.customer.email).toBe("c@d.co");
    expect(value.orders[0]!.customer.phone).toBe("[REDACTED:phone]");
    expect(counts.email).toBeUndefined();
  });

  it("masks and drops fields", () => {
    const policy: MaskingPolicy = {
      rules: [
        { path: "orders[*].tracking_number", action: "mask" },
        { path: "orders[*].customer.note", action: "drop" },
      ],
    };
    const { value, counts } = maskPii(response, { policy });
    expect(value.orders[0]).toEqual({
      id: 1,
      tracking_number: FIELD_MASK,
      customer: { email: "[REDACTED:email]", phone: "[REDACTED:phone]" },
    });
    expect(counts.field).toBe(2);
  });

  it("supports * and ** and picks the safest of several matches", () => {
    const allowAll: MaskingPolicy = { rules: [{ path: "**.email", action: "allow" }] };
    expect(maskPii(response, { policy: allowAll }).value.orders[1]!.customer.email).toBe("c@d.co");
    const both: MaskingPolicy = {
      rules: [
        { path: "orders[*].*.email", action: "allow" },
        { path: "**.customer", action: "drop" },
      ],
    };
    expect(maskPii(response, { policy: both }).value.orders[0]).toEqual({ id: 1, tracking_number: "1Z999" });
  });

  it("scopes rules to their tool", () => {
    const policy: MaskingPolicy = { rules: [{ path: "orders[*].customer.email", action: "allow", tool: "listOrders" }] };
    expect(maskPii(response, { policy, tool: "listOrders" }).value.orders[0]!.customer.email).toBe("a@b.co");
    expect(maskPii(response, { policy, tool: "other" }).value.orders[0]!.customer.email).toBe("[REDACTED:email]");
  });

  it("never lets allow uncover card, SIN, SSN or RRN numbers", () => {
    const policy: MaskingPolicy = { rules: [{ path: "user", action: "allow" }] };
    const { value } = maskPii(
      { user: { email: "a@b.co", note: "SIN 046 454 286, card 4111111111111111", sin: "046454286", card_brand: "visa" } },
      { policy },
    );
    expect(value.user).toEqual({
      email: "a@b.co",
      note: "SIN [REDACTED:sin], card [REDACTED:************1111]",
      sin: "[REDACTED:sin]",
      card_brand: "visa",
    });
  });

  it("works on top-level arrays", () => {
    const policy: MaskingPolicy = { rules: [{ path: "[*].email", action: "allow" }] };
    expect(maskPii([{ email: "a@b.co" }], { policy }).value).toEqual([{ email: "a@b.co" }]);
  });
});

describe("failure handling", () => {
  it("throws PiiMaskingError when it runs over its budget", () => {
    let t = 0;
    const now = () => (t += 50);
    const big = Array.from({ length: 2000 }, (_, i) => ({ i, email: `u${i}@x.co` }));
    expect(() => maskPii(big, { now })).toThrow(PiiMaskingError);
  });

  it("wraps unexpected errors in PiiMaskingError", () => {
    const evil = {
      get boom() {
        throw new Error("getter failed");
      },
    };
    expect(() => maskPii(evil)).toThrow(PiiMaskingError);
  });

  it("finishes a 1 MB response well inside the budget", () => {
    const rows = Array.from({ length: 5000 }, (_, i) => ({
      id: i,
      name: `Customer ${i}`,
      email: `c${i}@example.com`,
      note: "Ordered 2 items, call 604-555-1234 or write to someone@example.org",
      sku: "SKU 100-200-3000",
    }));
    const t = performance.now();
    maskPii({ rows }, { policy: { rules: [{ path: "rows[*].sku", action: "allow" }, { path: "**.note", action: "mask" }] } });
    expect(performance.now() - t).toBeLessThan(200);
  });
});

describe("policy parsing", () => {
  it("validates paths", () => {
    expect(rulePathError("orders[*].tracking_number")).toBeNull();
    expect(rulePathError("[*].email")).toBeNull();
    expect(rulePathError("**.email")).toBeNull();
    expect(rulePathError("orders..x")).not.toBeNull();
    expect(rulePathError("a[0]")).not.toBeNull();
    expect(rulePathError("")).not.toBeNull();
  });

  it("parses stored policies and rejects malformed ones", () => {
    expect(parseMaskingPolicy({ rules: [] })).toEqual({ rules: [] });
    expect(parseMaskingPolicy(null)).toEqual({ rules: [] });
    expect(parseMaskingPolicy({ rules: [{ path: "a.b", action: "allow", tool: "t", source: "spec" }] })).toEqual({
      rules: [{ path: "a.b", action: "allow", tool: "t", source: "spec" }],
    });
    expect(() => parseMaskingPolicy({ rules: [{ path: "a", action: "show" }] })).toThrow(PolicyError);
    expect(() => parseMaskingPolicy({ rules: "x" })).toThrow(PolicyError);
  });
});

describe("x-agent-gate-pii", () => {
  it("reads marks from a response schema", () => {
    const warnings: string[] = [];
    const rules = piiRulesFromSchema(
      {
        type: "object",
        properties: {
          orders: {
            type: "array",
            items: {
              allOf: [
                {
                  type: "object",
                  properties: {
                    tracking_number: { type: "string", "x-agent-gate-pii": "allow" },
                    memo: { type: "string", "x-agent-gate-pii": "drop" },
                    odd: { type: "string", "x-agent-gate-pii": "hide" },
                  },
                },
              ],
            },
          },
        },
      },
      warnings,
      "GET /orders",
    );
    expect(rules).toEqual([
      { path: "orders[*].tracking_number", action: "allow", source: "spec" },
      { path: "orders[*].memo", action: "drop", source: "spec" },
    ]);
    expect(warnings).toHaveLength(1);
  });
});
