import { maskPii, type MaskCounts, type MaskOptions, type UpstreamRequest } from "@agent-gate/core";
import { UnsafeUrlError, type SafeFetcher } from "@agent-gate/core/net";
import type { AuditReason } from "./audit.ts";

/** A failure the agent may read about; `code` goes to the audit log. */
export class UpstreamError extends Error {
  readonly code: AuditReason;
  /** HTTP status of the API's answer, when there was one. */
  readonly httpStatus: number | null;

  constructor(message: string, code: AuditReason, httpStatus: number | null = null) {
    super(message);
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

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
  /** Time from sending the request to the end of the body. */
  upstreamMs: number;
  responseBytes: number;
}

/** Thrown when the response could not be checked for PII. The original is never returned (ADR-7). */
export class MaskingFailedError extends UpstreamError {
  constructor(httpStatus: number) {
    super(
      "Agent Gate withheld this response because it could not check it for personal information. Try again, or ask for less data.",
      "masking_failed",
      httpStatus,
    );
  }
}

export async function callUpstream(
  req: UpstreamRequest,
  opts: UpstreamOptions,
  masking: Pick<MaskOptions, "policy" | "tool"> = {},
): Promise<UpstreamResult> {
  let res: Awaited<ReturnType<SafeFetcher["fetch"]>>;
  const started = performance.now();
  try {
    res = await opts.fetcher.fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body,
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
  } catch (e) {
    if (e instanceof UnsafeUrlError) throw new UpstreamError(`The API URL is not allowed: ${e.message}`, "upstream_url_blocked");
    if ((e as Error).name === "TimeoutError") throw new UpstreamError("The API timed out.", "upstream_timeout");
    throw new UpstreamError("The API could not be reached.", "upstream_unreachable");
  }

  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel();
    throw new UpstreamError(`The API answered with a redirect (${res.status}), which is not followed.`, "upstream_redirect", res.status);
  }

  const { text, bytes } = await readLimited(res, opts.maxResponseBytes);
  const upstreamMs = Math.round(performance.now() - started);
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
    throw new MaskingFailedError(res.status);
  }
  const { value, counts } = masked;
  return { status: res.status, ok: res.ok, body: value, masked: counts, upstreamMs, responseBytes: bytes };
}

async function readLimited(res: Awaited<ReturnType<SafeFetcher["fetch"]>>, maxBytes: number): Promise<{ text: string; bytes: number }> {
  if (!res.body) return { text: "", bytes: 0 };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new UpstreamError(`The API response is larger than ${Math.round(maxBytes / 1024)} KB.`, "upstream_too_large", res.status);
    }
    chunks.push(value);
  }
  return { text: new TextDecoder().decode(Buffer.concat(chunks)), bytes: size };
}
