import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.ts";

const HTTPS = { GATEWAY_PUBLIC_URL: "https://mcp-ca.example", AUTH_ISSUER: "https://auth-ca.example" };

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

  it("requires https gateway and issuer URLs in production", () => {
    expect(() => loadConfig({ NODE_ENV: "production" })).toThrow(/must be https/);
    expect(loadConfig({ NODE_ENV: "production", ...HTTPS }).AUTH_ISSUER).toBe(HTTPS.AUTH_ISSUER);
  });
});
