import { describe, expect, it } from "vitest";
import { Envelope, envelopeFromEnv } from "./envelope.ts";

const ctx = { projectId: "p1", kind: "handoff_hs256", name: "" };

describe("envelope encryption", () => {
  const env = new Envelope(new Map([[1, Buffer.alloc(32, 1)]]), 1);

  it("round-trips and never stores the plaintext", () => {
    const sealed = env.seal("super-secret-value", ctx);
    expect(sealed.keyVersion).toBe(1);
    expect(sealed.nonce).toHaveLength(12);
    expect(sealed.ciphertext.includes(Buffer.from("super-secret-value"))).toBe(false);
    expect(sealed.ciphertext.toString("hex")).not.toContain(Buffer.from("super-secret").toString("hex"));
    expect(env.open(sealed, ctx)).toBe("super-secret-value");
  });

  it("uses a fresh nonce every time", () => {
    expect(env.seal("x", ctx).nonce.equals(env.seal("x", ctx).nonce)).toBe(false);
  });

  it("refuses a ciphertext moved to another project's row", () => {
    const sealed = env.seal("v", ctx);
    expect(() => env.open(sealed, { ...ctx, projectId: "p2" })).toThrow();
  });

  it("refuses a tampered ciphertext", () => {
    const sealed = env.seal("v", ctx);
    sealed.ciphertext[0]! ^= 1;
    expect(() => env.open(sealed, ctx)).toThrow();
  });

  it("seals with the newest key and still opens older ones", () => {
    const v1 = new Envelope(new Map([[1, Buffer.alloc(32, 1)]]), 1);
    const old = v1.seal("v", ctx);
    const rotated = envelopeFromEnv({ AG_KEK_V1: Buffer.alloc(32, 1).toString("base64"), AG_KEK_V2: Buffer.alloc(32, 2).toString("base64") }, false);
    expect(rotated.seal("v", ctx).keyVersion).toBe(2);
    expect(rotated.open(old, ctx)).toBe("v");
  });

  it("requires a key outside development", () => {
    expect(() => envelopeFromEnv({}, false)).toThrow(/AG_KEK_V1/);
  });
});
