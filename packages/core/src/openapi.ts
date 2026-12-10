/**
 * OpenAPI 3.x → MCP tool conversion.
 *
 * One OpenAPI operation becomes one MCP tool. The tool's input schema is a
 * flat JSON object: path/query/header parameters become top-level properties
 * and the request body (if any) becomes `body`. The `binding` records where
 * each argument goes so the gateway can rebuild the HTTP request.
 */
import { parse as parseYaml } from "yaml";
import { isForbiddenHeader } from "./headers.ts";
import { piiRulesFromSchema, type PolicyRule } from "./pii/policy.ts";
import { MAX_TOOL_DESCRIPTION, sanitizeDescription, sanitizeSchema } from "./sanitize.ts";
import type { ToolAccess } from "./types.ts";

export const HTTP_METHODS = ["get", "post", "put", "patch", "delete"] as const;
export type HttpMethod = Uppercase<(typeof HTTP_METHODS)[number]>;

export type ParamLocation = "path" | "query" | "header";

export interface ParamBinding {
  /** Property name in the tool's input schema. */
  arg: string;
  /** Parameter name in the HTTP request. */
  name: string;
  in: ParamLocation;
  required: boolean;
}

export interface OperationBinding {
  params: ParamBinding[];
  body?: { arg: string; contentType: string; required: boolean };
}

export interface GeneratedTool {
  /**
   * Stable identity across uploads (B-07): `op:<operationId>`, or
   * `METHOD /path` when the operation has no (unique) operationId. The display
   * name may change; the database matches tools on this key.
   */
  operationKey: string;
  name: string;
  description: string | null;
  method: HttpMethod;
  path: string;
  inputSchema: JsonSchema;
  access: ToolAccess;
  binding: OperationBinding;
  /** Masking rules from `x-agent-gate-pii` marks in the success response schema (ADR-7). */
  piiRules?: Omit<PolicyRule, "tool">[];
}

export type JsonSchema = Record<string, unknown>;

export interface ParsedSpec {
  doc: Record<string, unknown>;
  format: "json" | "yaml";
  title: string | null;
  specVersion: string;
  /** First absolute server URL in the spec, if any. */
  serverUrl: string | null;
}

export class SpecError extends Error {}

export const MAX_SPEC_BYTES = 2 * 1024 * 1024;
/** Limits that keep a small spec from expanding into a huge schema (B-04). */
export const MAX_TOOLS_PER_SPEC = 200;
export const MAX_SCHEMA_NODES_PER_TOOL = 2000;
export const MAX_SCHEMA_BYTES_PER_TOOL = 64 * 1024;

/** Parses an OpenAPI document from JSON or YAML text and checks it is OpenAPI 3.x. */
export function parseSpec(source: string): ParsedSpec {
  if (new TextEncoder().encode(source).length > MAX_SPEC_BYTES) {
    throw new SpecError("The spec is larger than 2 MB.");
  }
  const trimmed = source.trim();
  if (!trimmed) throw new SpecError("The spec is empty.");

  let doc: unknown;
  let format: ParsedSpec["format"];
  try {
    if (trimmed.startsWith("{")) {
      doc = JSON.parse(trimmed);
      format = "json";
    } else {
      doc = parseYaml(trimmed, { maxAliasCount: 100 });
      format = "yaml";
    }
  } catch (e) {
    throw new SpecError(`Could not read the spec: ${(e as Error).message}`);
  }

  if (!isObject(doc)) throw new SpecError("The spec must be a JSON or YAML object.");
  if (typeof doc.swagger === "string") {
    throw new SpecError("Swagger 2.0 is not supported yet. Convert it to OpenAPI 3 first.");
  }
  const version = doc.openapi;
  if (typeof version !== "string" || !version.startsWith("3.")) {
    throw new SpecError("Only OpenAPI 3.x documents are supported (missing `openapi: 3.x`).");
  }
  if (!isObject(doc.paths)) throw new SpecError("The spec has no `paths`.");

  const info = isObject(doc.info) ? doc.info : {};
  const servers = Array.isArray(doc.servers) ? doc.servers : [];
  const serverUrl =
    servers
      .map((s) => (isObject(s) && typeof s.url === "string" ? s.url : null))
      .find((u): u is string => !!u && /^https?:\/\//.test(u)) ?? null;

  return {
    doc,
    format,
    title: typeof info.title === "string" ? info.title : null,
    specVersion: version,
    serverUrl,
  };
}

/** Converts every supported operation in the spec into a tool definition. */
export function generateTools(doc: Record<string, unknown>): { tools: GeneratedTool[]; warnings: string[] } {
  const warnings: string[] = [];
  const tools: GeneratedTool[] = [];
  const usedNames = new Set<string>();
  const usedKeys = new Set<string>();
  const resolver = new RefResolver(doc, warnings);
  const paths = isObject(doc.paths) ? doc.paths : {};

  // Response schemas are only inlined when the spec uses the extension at all.
  const hasPiiMarks = JSON.stringify(doc).includes("x-agent-gate-pii");
  let operationCount = 0;
  for (const rawItem of Object.values(paths)) {
    const item = resolver.resolve(rawItem);
    if (isObject(item)) operationCount += HTTP_METHODS.filter((m) => isObject(item[m])).length;
  }
  if (operationCount > MAX_TOOLS_PER_SPEC) {
    throw new SpecError(
      `The spec has ${operationCount} operations; the limit is ${MAX_TOOLS_PER_SPEC}. Split it into smaller specs.`,
    );
  }

  for (const [path, rawItem] of Object.entries(paths)) {
    const item = resolver.resolve(rawItem);
    if (!isObject(item)) continue;
    const sharedParams = Array.isArray(item.parameters) ? item.parameters : [];

    for (const method of HTTP_METHODS) {
      const op = resolver.resolve(item[method]);
      if (!isObject(op)) continue;
      const label = `${method.toUpperCase()} ${path}`;
      resolver.startTool(label);

      const name = uniqueName(toolName(op.operationId, method, path), usedNames);
      const operationKey = operationKeyFor(op.operationId, label, usedKeys, warnings);
      const params = mergeParams(sharedParams, Array.isArray(op.parameters) ? op.parameters : [], resolver);

      const properties: Record<string, JsonSchema> = {};
      const required: string[] = [];
      const binding: OperationBinding = { params: [] };

      for (const p of params) {
        if (p.in === "cookie") {
          warnings.push(`${label}: cookie parameter "${p.name}" is skipped.`);
          continue;
        }
        if (p.in === "header" && isForbiddenHeader(p.name)) {
          warnings.push(`${label}: header "${p.name}" is set by the gateway and was not exposed to agents.`);
          continue;
        }
        const arg = properties[p.name] ? `${p.in}_${p.name}` : p.name;
        const schema = isObject(p.schema) ? resolver.deep(p.schema) : { type: "string" };
        properties[arg] = withDescription(schema, p.description);
        const isRequired = p.in === "path" || p.required === true;
        if (isRequired) required.push(arg);
        binding.params.push({ arg, name: p.name, in: p.in, required: isRequired });
      }

      const body = resolver.resolve(op.requestBody);
      if (isObject(body) && isObject(body.content)) {
        const contentType = pickContentType(Object.keys(body.content));
        if (contentType) {
          const media = resolver.resolve(body.content[contentType]);
          const schema = isObject(media) && isObject(media.schema) ? resolver.deep(media.schema) : {};
          const arg = properties.body ? "request_body" : "body";
          properties[arg] = withDescription(schema, typeof body.description === "string" ? body.description : undefined);
          if (body.required === true) required.push(arg);
          binding.body = { arg, contentType, required: body.required === true };
        } else {
          warnings.push(`${label}: request body type ${Object.keys(body.content).join(", ")} is not supported.`);
        }
      }

      // ADR-8: descriptions are cleaned before they are stored or shown to agents.
      let inputSchema: JsonSchema = sanitizeSchema({ type: "object", properties });
      if (required.length) inputSchema.required = required;
      if (JSON.stringify(inputSchema).length > MAX_SCHEMA_BYTES_PER_TOOL) {
        // Keep the argument names but drop their detailed schemas.
        warnings.push(`${label}: the input schema is too large and was simplified.`);
        inputSchema = {
          type: "object",
          properties: Object.fromEntries(Object.keys(properties).map((k) => [k, {}])),
          ...(required.length ? { required } : {}),
        };
      }

      const piiRules = hasPiiMarks ? piiRulesFromSchema(successSchema(op, resolver), warnings, label) : [];

      tools.push({
        operationKey,
        name,
        description: sanitizeDescription(describe(op), MAX_TOOL_DESCRIPTION),
        method: method.toUpperCase() as HttpMethod,
        path,
        inputSchema,
        access: method === "get" ? "read" : "write",
        binding,
        ...(piiRules.length ? { piiRules } : {}),
      });
    }
  }

  if (tools.length === 0) warnings.push("No operations were found in `paths`.");
  return { tools, warnings };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** The JSON schema of the first 2xx response, with $refs inlined; {} when there is none. */
function successSchema(op: Record<string, unknown>, resolver: RefResolver): JsonSchema {
  if (!isObject(op.responses)) return {};
  const code = Object.keys(op.responses).find((c) => /^2(\d\d|XX)$/i.test(c));
  const res = code ? resolver.resolve(op.responses[code]) : undefined;
  if (!isObject(res) || !isObject(res.content)) return {};
  const type = Object.keys(res.content).find((t) => t.includes("json"));
  const media = type ? resolver.resolve(res.content[type]) : undefined;
  return isObject(media) && isObject(media.schema) ? resolver.deep(media.schema) : {};
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

interface RawParam {
  name: string;
  in: ParamLocation | "cookie";
  required?: boolean;
  description?: string;
  schema?: unknown;
}

function mergeParams(shared: unknown[], own: unknown[], resolver: RefResolver): RawParam[] {
  const byKey = new Map<string, RawParam>();
  for (const raw of [...shared, ...own]) {
    const p = resolver.resolve(raw);
    if (!isObject(p) || typeof p.name !== "string" || typeof p.in !== "string") continue;
    if (!["path", "query", "header", "cookie"].includes(p.in)) continue;
    // Operation-level parameters override path-level ones with the same name+location.
    byKey.set(`${p.in}:${p.name}`, p as unknown as RawParam);
  }
  return [...byKey.values()];
}

function pickContentType(types: string[]): string | null {
  return (
    types.find((t) => t === "application/json") ??
    types.find((t) => /^application\/[\w.+-]*json/.test(t)) ??
    null
  );
}

function toolName(operationId: unknown, method: string, path: string): string {
  const base =
    typeof operationId === "string" && operationId.trim()
      ? operationId
      : `${method}_${path.replace(/[{}]/g, "")}`;
  const clean = base
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
  return (clean || method).slice(0, 60);
}

export const MAX_OPERATION_KEY_LENGTH = 300;

function operationKeyFor(operationId: unknown, label: string, used: Set<string>, warnings: string[]): string {
  const id = typeof operationId === "string" ? operationId.trim() : "";
  let key = id ? `op:${id}` : label;
  if (id && used.has(key)) {
    warnings.push(`${label}: operationId "${id}" is used more than once; this operation is tracked by its method and path.`);
    key = label;
  }
  if (key.length > MAX_OPERATION_KEY_LENGTH) key = label.slice(0, MAX_OPERATION_KEY_LENGTH);
  used.add(key);
  return key;
}

function uniqueName(name: string, used: Set<string>): string {
  let candidate = name;
  for (let i = 2; used.has(candidate); i++) candidate = `${name}_${i}`;
  used.add(candidate);
  return candidate;
}

function describe(op: Record<string, unknown>): string | null {
  const parts = [op.summary, op.description].filter((s): s is string => typeof s === "string" && !!s.trim());
  const unique = [...new Set(parts.map((s) => s.trim()))];
  return unique.length ? unique.join("\n\n") : null;
}

function withDescription(schema: JsonSchema, description?: string): JsonSchema {
  return description && !schema.description ? { ...schema, description } : schema;
}

/** Resolves local `#/...` references, guarding against cycles. */
class RefResolver {
  private readonly root: Record<string, unknown>;
  private readonly warnings: string[];
  private nodes = 0;
  private label = "";
  private overBudget = false;

  /** Resets the per-tool node budget. */
  startTool(label: string) {
    this.nodes = 0;
    this.label = label;
    this.overBudget = false;
  }

  constructor(root: Record<string, unknown>, warnings: string[]) {
    this.root = root;
    this.warnings = warnings;
  }

  /** Follows a top-level $ref chain on one value. */
  resolve(value: unknown, seen: Set<string> = new Set()): unknown {
    if (!isObject(value) || typeof value.$ref !== "string") return value;
    const ref = value.$ref;
    if (seen.has(ref)) return {};
    seen.add(ref);
    return this.resolve(this.lookup(ref), seen);
  }

  /** Returns a copy of a schema with every local $ref inlined. Cycles become `{}`. */
  deep(value: unknown, stack: string[] = [], depth = 0): JsonSchema {
    return this.inline(value, stack, depth) as JsonSchema;
  }

  private inline(value: unknown, stack: string[], depth: number): unknown {
    if (depth > 32) return {};
    if (typeof value === "object" && value !== null && ++this.nodes > MAX_SCHEMA_NODES_PER_TOOL) {
      if (!this.overBudget) {
        this.overBudget = true;
        this.warnings.push(`${this.label}: the schema is too large; deep parts were simplified.`);
      }
      return {};
    }
    if (Array.isArray(value)) return value.map((v) => this.inline(v, stack, depth + 1));
    if (!isObject(value)) return value;
    if (typeof value.$ref === "string") {
      const ref = value.$ref;
      if (stack.includes(ref)) {
        this.warnings.push(`Recursive schema ${ref} was simplified.`);
        return {};
      }
      return this.inline(this.lookup(ref), [...stack, ref], depth + 1);
    }
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.inline(v, stack, depth + 1)]));
  }

  private lookup(ref: string): unknown {
    if (!ref.startsWith("#/")) {
      this.warnings.push(`External reference ${ref} is not supported.`);
      return {};
    }
    let node: unknown = this.root;
    for (const raw of ref.slice(2).split("/")) {
      const key = decodeURIComponent(raw).replace(/~1/g, "/").replace(/~0/g, "~");
      node = isObject(node) ? node[key] : undefined;
    }
    if (node === undefined) {
      this.warnings.push(`Reference ${ref} was not found.`);
      return {};
    }
    return node;
  }
}
