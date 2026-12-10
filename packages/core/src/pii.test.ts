import { describe, expect, it } from "vitest";
import { maskPii, maskText } from "./pii.ts";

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
