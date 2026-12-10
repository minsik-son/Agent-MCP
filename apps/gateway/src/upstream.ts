import { maskPii, type MaskCounts, type MaskOptions, type UpstreamRequest } from "@agent-gate/core";
import { UnsafeUrlError, type SafeFetcher } from "@agent-gate/core/net";

export class UpstreamError extends Error {}

export interface UpstreamOptions {
  /** SSRF-safe fetch: checks the address at connect time, never follows redirects. */
  fetcher: SafeFetcher;
  timeoutMs: number;
  maxResponseBytes: number;
  /** Replaces maskPii (tests). */
  mask?: typeof maskPii;
}

export interface UpstreamResult {
  status: number;
  ok: boolean;
  /** Parsed JSON when possible, otherwise text. PII already masked. */
  body: unknown;
  masked: MaskCounts;
}

/** Thrown when the response could not be checked for PII. The original is never returned (ADR-7). */
export class MaskingFailedError extends UpstreamError {}

export async function callUpstream(
  req: UpstreamRequest,
  opts: UpstreamOptions,
  masking: Pick<MaskOptions, "policy" | "tool"> = {},
): Promise<UpstreamResult> {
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

  let masked: ReturnType<typeof maskPii>;
  try {
    masked = (opts.mask ?? maskPii)(body, masking);
  } catch (e) {
    // Only the error name: the message could quote the response.
    console.error("[gateway] PII masking failed; response withheld", { tool: masking.tool, error: (e as Error).name });
    throw new MaskingFailedError(
      "Agent Gate withheld this response because it could not check it for personal information. Try again, or ask for less data.",
    );
  }
  const { value, counts } = masked;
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
