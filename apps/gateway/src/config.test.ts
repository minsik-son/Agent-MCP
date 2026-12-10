import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.ts";

describe("loadConfig", () => {
  it("allows private upstreams in development", () => {
    expect(loadConfig({ ALLOW_PRIVATE_UPSTREAMS: "true" }).ALLOW_PRIVATE_UPSTREAMS).toBe(true);
  });

  it("refuses to start with private upstreams in production (B-20)", () => {
    expect(() => loadConfig({ NODE_ENV: "production", ALLOW_PRIVATE_UPSTREAMS: "true" })).toThrow(
      /not allowed when NODE_ENV=production/,
    );
    expect(loadConfig({ NODE_ENV: "production" }).ALLOW_PRIVATE_UPSTREAMS).toBe(false);
  });
});
