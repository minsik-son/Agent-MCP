import { describe, expect, it } from "vitest";
import { isGlobalUnicast } from "./ip.ts";

describe("isGlobalUnicast", () => {
  it.each([
    "127.0.0.1",
    "10.0.0.5",
    "172.16.3.4",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "198.18.0.1", // B-05
    "192.0.0.8", // B-05
    "224.0.0.1", // B-05
    "255.255.255.255",
    "::",
    "::1",
    "::7f00:1", // B-05: IPv4-compatible loopback
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "64:ff9b::7f00:1", // B-05: NAT64
    "2002:7f00:1::", // B-05: 6to4
    "fec0::1", // B-05: site-local
    "fc00::1",
    "fe80::1%eth0",
    "ff02::1",
    "2001:db8::1",
    "2001:0:4136:e378::1", // Teredo
    "not-an-ip",
  ])("refuses %s", (ip) => {
    expect(isGlobalUnicast(ip)).toBe(false);
  });

  it.each(["1.1.1.1", "8.8.8.8", "142.250.72.14", "2606:4700:4700::1111", "[2001:4860:4860::8888]", "::ffff:8.8.8.8"])(
    "allows %s",
    (ip) => {
      expect(isGlobalUnicast(ip)).toBe(true);
    },
  );
});
