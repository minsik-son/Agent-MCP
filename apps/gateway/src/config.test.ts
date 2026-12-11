import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.ts";

const HTTPS = {
  GATEWAY_PUBLIC_URL: "https://mcp-ca.example",
  AUTH_ISSUER: "https://auth-ca.example",
  ASSERTION_JWKS: '{"keys":[]}',
  AG_KEK_V1: Buffer.alloc(32, 1).toString("base64"),
  SUPABASE_URL: "https://project.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "service-role",
};

describe("loadConfig", () => {
  it("allows private upstreams in development", () => {
    expect(loadConfig({ ALLOW_PRIVATE_UPSTREAMS: "true" }).ALLOW_PRIVATE_UPSTREAMS).toBe(true);
  });

  it("refuses to start with private upstreams in production (B-20)", () => {
    expect(() => loadConfig({ NODE_ENV: "production", ALLOW_PRIVATE_UPSTREAMS: "true", ...HTTPS })).toThrow(
      /not allowed when NODE_ENV=production/,
    );
    expect(loadConfig({ NODE_ENV: "production", ...HTTPS }).ALLOW_PRIVATE_UPSTREAMS).toBe(false);
  });

  it("requires Supabase in production", () => {
    expect(() => loadConfig({ NODE_ENV: "production", ...HTTPS, SUPABASE_URL: undefined })).toThrow(/SUPABASE_URL/);
  });

  it("requires the assertion keys and the KEK in production", () => {
    expect(() => loadConfig({ NODE_ENV: "production", ...HTTPS, ASSERTION_JWKS: undefined })).toThrow(/ASSERTION_JWKS/);
    expect(() => loadConfig({ NODE_ENV: "production", ...HTTPS, AG_KEK_V1: undefined })).toThrow(/AG_KEK_V1/);
  });

  it("requires https gateway and issuer URLs in production", () => {
    expect(() => loadConfig({ NODE_ENV: "production" })).toThrow(/must be https/);
    expect(loadConfig({ NODE_ENV: "production", ...HTTPS }).AUTH_ISSUER).toBe(HTTPS.AUTH_ISSUER);
  });
});
