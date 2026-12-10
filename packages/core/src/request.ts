/**
 * Turns an MCP tool call (tool + arguments) back into the HTTP request
 * described by the OpenAPI operation.
 */
import type { OperationBinding } from "./openapi.ts";

export class ToolInputError extends Error {}

export interface ToolRequestTarget {
  method: string;
  path: string;
  binding: OperationBinding;
}

export interface UpstreamRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

/**
 * Headers an agent must never control: credentials are attached by the gateway
 * (week 3), and transport headers are owned by the HTTP client.
 */
const BLOCKED_HEADERS = new Set([
  "authorization",
  "cookie",
  "host",
  "content-length",
  "connection",
  "transfer-encoding",
  "proxy-authorization",
  "x-forwarded-for",
  "x-forwarded-host",
]);

function scalar(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

export function buildUpstreamRequest(
  baseUrl: string,
  target: ToolRequestTarget,
  args: Record<string, unknown> = {},
): UpstreamRequest {
  let path = target.path;
  const query = new URLSearchParams();
  const headers: Record<string, string> = { accept: "application/json" };

  for (const p of target.binding.params) {
    const value = args[p.arg];
    if (value === undefined || value === null || value === "") {
      if (p.required) throw new ToolInputError(`Missing required argument "${p.arg}".`);
      continue;
    }
    switch (p.in) {
      case "path":
        if (scalar(value) === "." || scalar(value) === "..") {
          throw new ToolInputError(`Invalid value for "${p.arg}".`);
        }
        path = path.split(`{${p.name}}`).join(encodeURIComponent(scalar(value)));
        break;
      case "query":
        for (const v of Array.isArray(value) ? value : [value]) query.append(p.name, scalar(v));
        break;
      case "header":
        if (!BLOCKED_HEADERS.has(p.name.toLowerCase())) headers[p.name.toLowerCase()] = scalar(value);
        break;
    }
  }

  if (/\{[^}]+\}/.test(path)) throw new ToolInputError(`Path ${target.path} has unfilled parameters.`);

  const base = new URL(baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
  // Join paths so "/v1" in the base URL is kept: base /v1/ + "orders/1".
  const url = new URL(path.replace(/^\//, ""), base);
  if (url.origin !== base.origin) throw new ToolInputError("Request URL escapes the API base URL.");
  url.search = query.toString();

  const request: UpstreamRequest = { url: url.toString(), method: target.method.toUpperCase(), headers };

  const body = target.binding.body;
  if (body) {
    const value = args[body.arg];
    if (value === undefined) {
      if (body.required) throw new ToolInputError(`Missing required argument "${body.arg}".`);
    } else {
      request.headers["content-type"] = body.contentType;
      request.body = JSON.stringify(value);
    }
  }

  return request;
}
