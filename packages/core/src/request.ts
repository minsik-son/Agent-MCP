/**
 * Turns an MCP tool call (tool + arguments) back into the HTTP request
 * described by the OpenAPI operation.
 */
import { isForbiddenHeader } from "./headers.ts";
import type { OperationBinding } from "./openapi.ts";
import { ToolInputError } from "./errors.ts";
import { activeBoundArgs, stripBoundArgs, type BoundParam } from "./subject.ts";
import { validateToolArguments } from "./validate.ts";

export { ToolInputError };

export interface ToolRequestTarget {
  method: string;
  path: string;
  binding: OperationBinding;
  /** The tool's input schema; arguments are validated against it first (B-13). */
  inputSchema: Record<string, unknown>;
  /** Arguments filled from the signed-in user, never from the agent (ADR-14). */
  boundParams?: readonly BoundParam[];
}

export interface BuildOptions {
  /** end_users.external_subject: the value for subject-bound parameters. */
  subject?: string;
}

export interface UpstreamRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}


function scalar(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

export function buildUpstreamRequest(
  baseUrl: string,
  target: ToolRequestTarget,
  agentArgs: Record<string, unknown> = {},
  opts: BuildOptions = {},
): UpstreamRequest {
  // Bound arguments are not the agent's to choose: drop whatever it sent, check
  // the rest against the schema it was shown, then fill them with the subject.
  const bound = activeBoundArgs(target.binding, target.boundParams);
  const args: Record<string, unknown> = { ...agentArgs };
  for (const a of bound) delete args[a];
  validateToolArguments(stripBoundArgs(target.inputSchema, bound), args);
  if (bound.size) {
    if (!opts.subject) throw new ToolInputError("This tool needs a signed-in user.");
    for (const a of bound) args[a] = opts.subject;
  }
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
        // Defence in depth: the converter already drops these parameters.
        if (!isForbiddenHeader(p.name)) headers[p.name.toLowerCase()] = scalar(value);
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
