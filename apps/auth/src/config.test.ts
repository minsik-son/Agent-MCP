import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.ts";

const prod = {
  NODE_ENV: "production",
  AUTH_ISSUER: "https://auth-ca.example",
  GATEWAY_PUBLIC_URL: "https://gw.example",
  AUTH_JWKS: '{"keys":[]}',
  AUTH_COOKIE_KEYS: "k1",
  SUPABASE_URL: "https://x.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "service",
  AG_KEK_V1: Buffer.alloc(32, 3).toString("base64"),
};

describe("config", () => {
  it("accepts a complete production config", () => {
    expect(loadConfig(prod).AUTH_COOKIE_KEYS).toEqual(["k1"]);
  });

  it.each([
    ["DEV_LOGIN_STUB", { DEV_LOGIN_STUB: "true" }],
    ["ALLOW_PRIVATE_FETCH", { ALLOW_PRIVATE_FETCH: "true" }],
    ["AUTH_JWKS", { AUTH_JWKS: undefined }],
    ["AUTH_COOKIE_KEYS", { AUTH_COOKIE_KEYS: undefined }],
    ["AUTH_ISSUER", { AUTH_ISSUER: "http://auth.example" }],
    ["AG_KEK_V1", { AG_KEK_V1: undefined }],
    ["AG_KEK_V1 length", { AG_KEK_V1: Buffer.alloc(16).toString("base64") }],
  ])("refuses to start in production with unsafe %s", (_name, override) => {
    expect(() => loadConfig({ ...prod, ...override })).toThrow();
  });
});
