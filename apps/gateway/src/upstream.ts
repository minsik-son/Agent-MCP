import { maskPii, type MaskResult, type UpstreamRequest } from "@agent-gate/core";
import { UnsafeUrlError, type SafeFetcher } from "@agent-gate/core/net";

export class UpstreamError extends Error {}

export interface UpstreamOptions {
  /** SSRF-safe fetch: checks the address at connect time, never follows redirects. */
  fetcher: SafeFetcher;
  timeoutMs: number;
  maxResponseBytes: number;
}

export interface UpstreamResult {
  status: number;
  ok: boolean;
  /** Parsed JSON when possible, otherwise text. PII already masked. */
  body: unknown;
  masked: MaskResult<unknown>["counts"];
}

export async function callUpstream(req: UpstreamRequest, opts: UpstreamOptions): Promise<UpstreamResult> {
  let res: Awaited<ReturnType<SafeFetcher["fetch"]>>;
  try {
    res = await opts.fetcher.fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body,
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
  } catch (e) {
    if (e instanceof UnsafeUrlError) throw new UpstreamError(`The API URL is not allowed: ${e.message}`);
    const reason = (e as Error).name === "TimeoutError" ? "timed out" : "could not be reached";
    throw new UpstreamError(`The API ${reason}.`);
  }

  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel();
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

async function readLimited(res: Awaited<ReturnType<SafeFetcher["fetch"]>>, maxBytes: number): Promise<string> {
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
