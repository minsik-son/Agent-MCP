/**
 * fetch() for calling business APIs on a user's behalf without SSRF (B-05, B-09).
 *
 * The address check runs inside the socket's own DNS lookup, so the address we
 * validate is the address we connect to: a hostname that resolves to a public
 * IP during a pre-check and to 127.0.0.1 at connect time (DNS rebinding) is
 * refused. IP-literal hosts skip DNS, so they are checked up front.
 */
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { isIP } from "node:net";
import { Agent, fetch as undiciFetch, type Dispatcher, type RequestInit, type Response } from "undici";
import { isGlobalUnicast } from "./ip.ts";

export class UnsafeUrlError extends Error {}

export type LookupFn = (
  hostname: string,
  options: { all: true },
  callback: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;

export interface SafeFetchOptions {
  /** Allow plain http:// (development only). */
  allowHttp: boolean;
  /** Allow private / loopback addresses (development and tests only). */
  allowPrivate: boolean;
  /** DNS resolver; tests inject a stub. */
  lookup?: LookupFn;
}

const defaultLookup: LookupFn = (hostname, options, callback) => dnsLookup(hostname, options, callback);

function guardedLookup(opts: SafeFetchOptions) {
  const resolve = opts.lookup ?? defaultLookup;
  return (
    hostname: string,
    options: { all?: boolean },
    callback: (err: Error | null, address: string | LookupAddress[], family?: number) => void,
  ) => {
    resolve(hostname, { all: true }, (err, addresses) => {
      if (err) return callback(err, "");
      const blocked = addresses.find((a) => !isGlobalUnicast(a.address));
      if (!addresses.length || (blocked && !opts.allowPrivate)) {
        return callback(new UnsafeUrlError(`${hostname} resolves to a non-public address.`), "");
      }
      if (options.all) return callback(null, addresses);
      const first = addresses[0]!;
      callback(null, first.address, first.family);
    });
  };
}

/** One dispatcher per option set; connections are pooled inside it. */
export function createSafeDispatcher(opts: SafeFetchOptions): Dispatcher {
  return new Agent({
    connect: { lookup: guardedLookup(opts) as never },
    // Keep pools modest: the gateway talks to many small APIs.
    connections: 16,
  });
}

/** Validates the URL itself (scheme, IP literals, credentials). Throws UnsafeUrlError. */
export function assertSafeUrl(rawUrl: string, opts: Pick<SafeFetchOptions, "allowHttp" | "allowPrivate">): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new UnsafeUrlError("Invalid URL.");
  }
  if (url.protocol !== "https:" && !(opts.allowHttp && url.protocol === "http:")) {
    throw new UnsafeUrlError(opts.allowHttp ? "Only http(s) URLs are allowed." : "Only https URLs are allowed.");
  }
  if (url.username || url.password) throw new UnsafeUrlError("URLs with credentials are not allowed.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !isGlobalUnicast(host) && !opts.allowPrivate) {
    throw new UnsafeUrlError("The URL points to a non-public address.");
  }
  if (!isIP(host) && /^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host) && !opts.allowPrivate) {
    throw new UnsafeUrlError("The URL points to a non-public host.");
  }
  return url;
}

export interface SafeFetcher {
  fetch(url: string, init?: Omit<RequestInit, "dispatcher" | "redirect">): Promise<Response>;
  close(): Promise<void>;
}

/** Creates a fetch that never follows redirects and only connects to public addresses. */
export function createSafeFetch(opts: SafeFetchOptions): SafeFetcher {
  const dispatcher = createSafeDispatcher(opts);
  return {
    async fetch(url, init = {}) {
      assertSafeUrl(url, opts);
      try {
        return await undiciFetch(url, { ...init, redirect: "manual", dispatcher });
      } catch (e) {
        // undici wraps connect errors in a TypeError("fetch failed") with the real cause.
        const cause = (e as { cause?: unknown }).cause;
        if (cause instanceof UnsafeUrlError) throw cause;
        throw e;
      }
    },
    close: () => dispatcher.close(),
  };
}
