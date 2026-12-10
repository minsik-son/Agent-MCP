import { describe, expect, it } from "vitest";
import { maskPii, maskText } from "./index.ts";

describe("maskText", () => {
  it("masks emails", () => {
    expect(maskText("contact jane.doe@example.com now")).toBe("contact [REDACTED:email] now");
  });

  it("masks North American and Korean phone numbers", () => {
    expect(maskText("call 604-555-1234")).toBe("call [REDACTED:phone]");
    expect(maskText("call +1 (604) 555-1234")).toContain("[REDACTED:phone]");
    expect(maskText("휴대폰 010-1234-5678")).toBe("휴대폰 [REDACTED:phone]");
  });

  it("masks government ids", () => {
    expect(maskText("ssn 123-45-6789")).toBe("ssn [REDACTED:ssn]");
    expect(maskText("sin 046 454 286")).toBe("sin [REDACTED:sin]");
    expect(maskText("rrn 900101-1234567")).toBe("rrn [REDACTED:rrn]");
  });

  it("keeps the last 4 digits of card numbers", () => {
    expect(maskText("card 4111 1111 1111 1111")).toBe("card [REDACTED:************1111]");
  });

  it("handles several emails and near-misses", () => {
    expect(maskText("a@b.co, x@y and c.d+e@sub.example.org.")).toBe(
      "[REDACTED:email], x@y and [REDACTED:email].",
    );
    expect(maskText("@@@ user@ @host.com")).toBe("@@@ user@ @host.com");
  });

  it("stays fast on huge strings without @ (B-03)", () => {
    const big = "a".repeat(1024 * 1024);
    const t = performance.now();
    const out = maskText(big);
    expect(performance.now() - t).toBeLessThan(50);
    expect(out.endsWith("[TRUNCATED]")).toBe(true);
    expect(out.length).toBe(64 * 1024 + "[TRUNCATED]".length);
  });

  it("stays fast on long digit and mixed strings", () => {
    const digits = "1234567890 ".repeat(5000);
    const t = performance.now();
    maskText(digits);
    maskText("x@".repeat(30000));
    expect(performance.now() - t).toBeLessThan(200);
  });

  it("leaves ordinary text alone", () => {
    expect(maskText("order #1042 shipped on 2026-12-10")).toBe("order #1042 shipped on 2026-12-10");
  });
});

describe("maskPii", () => {
  it("walks nested objects and counts masked values", () => {
    const { value, counts } = maskPii({
      id: 7,
      customer: { email: "a@b.co", phones: ["604-555-1234"] },
    });
    expect(value).toEqual({
      id: 7,
      customer: { email: "[REDACTED:email]", phones: ["[REDACTED:phone]"] },
    });
    expect(counts).toEqual({ email: 1, phone: 1 });
  });
});

describe("B-10 and B-11 (design doc)", () => {
  it("masks numeric phone and card values and an email used as a key (B-10)", () => {
    const { value, counts } = maskPii({ phone: 6045551234, card: 4111111111111111, "jane@example.com": { orders: 3 } });
    expect(value).toEqual({ phone: "[REDACTED:phone]", card: "[REDACTED:card]", "[REDACTED:email]": { orders: 3 } });
    expect(counts).toEqual({ phone: 1, card: 1, email: 1 });
  });

  it("leaves epoch ms, order numbers, SKUs and lot numbers alone (B-11)", () => {
    for (const s of ["1733789000000", "ORD-2026-000123-4567", "SKU 100-200-3000", "lot 123 456 789"]) {
      expect(maskText(s)).toBe(s);
    }
  });

  it("checks Luhn and issuer prefixes for cards", () => {
    expect(maskText("4111111111111112")).toBe("4111111111111112");
    expect(maskText("5555555555554444")).toBe("[REDACTED:************4444]");
    expect(maskText("3782 822463 10005")).toBe("[REDACTED:***********0005]");
  });

  it("keeps two keys apart when both mask to the same text", () => {
    const { value } = maskPii({ "a@b.co": 1, "c@d.co": 2 });
    expect(value).toEqual({ "[REDACTED:email]": 1, "[REDACTED:email]#2": 2 });
  });

  it("matches key names by word, not by substring", () => {
    const input = { hotel: "Fairmont", business: "Maple", company: "Pan Am", cardinality: 9 };
    expect(maskPii(input).value).toEqual(input);
    expect(maskPii({ customerEmail: "x", phone_number: "y", dateOfBirth: "z" }).value).toEqual({
      customerEmail: "[REDACTED:email]",
      phone_number: "[REDACTED:phone]",
      dateOfBirth: "[REDACTED:dob]",
    });
  });
});
