import { describe, expect, it } from "vitest";
import { assertPublicUrl, UpstreamError } from "./upstream.ts";

describe("assertPublicUrl", () => {
  it.each([
    "http://127.0.0.1/orders",
    "http://localhost:8080/",
    "http://10.1.2.3/",
    "http://169.254.169.254/latest/meta-data/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "ftp://example.com/",
  ])("rejects %s", async (url) => {
    await expect(assertPublicUrl(url)).rejects.toBeInstanceOf(UpstreamError);
  });

  it("accepts a public IP", async () => {
    await expect(assertPublicUrl("https://1.1.1.1/")).resolves.toBeUndefined();
  });
});
