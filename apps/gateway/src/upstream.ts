import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { maskPii, type MaskResult, type UpstreamRequest } from "@agent-gate/core";

/** Addresses the gateway must never call on a business's behalf (SSRF guard). */
const PRIVATE = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // cloud metadata endpoints live here
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
] as const) {
  PRIVATE.addSubnet(net, prefix, "ipv4");
}
PRIVATE.addAddress("::", "ipv6");
PRIVATE.addAddress("::1", "ipv6");
PRIVATE.addSubnet("fc00::", 7, "ipv6");
PRIVATE.addSubnet("fe80::", 10, "ipv6");

export class UpstreamError extends Error {}

export interface UpstreamOptions {
  allowPrivateHosts: boolean;
  timeoutMs: number;
  maxResponseBytes: number;
}

function isPrivate(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return PRIVATE.check(address, "ipv4");
  if (family === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
    return mapped ? PRIVATE.check(mapped, "ipv4") : PRIVATE.check(address, "ipv6");
  }
  return true;
}

/**
 * Rejects non-http(s) URLs and hosts that resolve to private networks.
 * TODO: pin the resolved address for the request itself to close the DNS-rebinding gap.
 */
export async function assertPublicUrl(rawUrl: string): Promise<void> {
  const url = new URL(rawUrl);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new UpstreamError("Only http(s) API URLs are allowed.");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
  if (addresses.length === 0 || addresses.some(isPrivate)) {
    throw new UpstreamError("The API base URL points to a private network address.");
  }
}

export interface UpstreamResult {
  status: number;
  ok: boolean;
  /** Parsed JSON when possible, otherwise text. PII already masked. */
  body: unknown;
  masked: MaskResult<unknown>["counts"];
}

export async function callUpstream(req: UpstreamRequest, opts: UpstreamOptions): Promise<UpstreamResult> {
  if (!opts.allowPrivateHosts) await assertPublicUrl(req.url);

  let res: Response;
  try {
    res = await fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body,
      redirect: "manual", // a redirect could point at an internal host
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
  } catch (e) {
    const reason = (e as Error).name === "TimeoutError" ? "timed out" : "could not be reached";
    throw new UpstreamError(`The API ${reason}.`);
  }

  if (res.status >= 300 && res.status < 400) {
    throw new UpstreamError(`The API answered with a redirect (${res.status}), which is not followed.`);
  }

  const text = await readLimited(res, opts.maxResponseBytes);
  let body: unknown = text;
  if (text && (res.headers.get("content-type") ?? "").includes("json")) {
    try {
      body = JSON.parse(text);
    } catch {
      // keep as text
    }
  }

  const { value, counts } = maskPii(body);
  return { status: res.status, ok: res.ok, body: value, masked: counts };
}

async function readLimited(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new UpstreamError(`The API response is larger than ${Math.round(maxBytes / 1024)} KB.`);
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}
