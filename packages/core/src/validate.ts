/**
 * Checks tool-call arguments against the tool's input schema (B-13).
 *
 * The schema comes from the business's spec, so it is only semi-trusted. To
 * keep a bad schema from stalling the gateway we validate against a copy
 * without the keywords that can be slow on hostile input (`pattern` and
 * `patternProperties` can be ReDoS, `uniqueItems` is quadratic) and without
 * `format`. The business's API still applies its own full validation.
 */
import { createRequire } from "node:module";
import type { ValidateFunction } from "ajv";
import { ToolInputError } from "./errors.ts";

// ajv ships CommonJS; createRequire keeps this working under Node's type stripping and in Next.js.
const require = createRequire(import.meta.url);
const Ajv2020 = require("ajv/dist/2020.js") as typeof import("ajv/dist/2020.js").default;

const ajv = new Ajv2020({
  strict: false, // OpenAPI schemas carry keywords JSON Schema does not know (example, xml, discriminator…)
  allErrors: false,
  validateFormats: false,
  validateSchema: false, // a schema Ajv cannot use is reported as a tool error, not a crash
  code: { optimize: false },
});

const UNSAFE_KEYWORDS = new Set(["pattern", "patternProperties", "uniqueItems", "format", "$id", "$schema", "$anchor", "$dynamicAnchor", "$dynamicRef"]);
const DATA_KEYS = new Set(["default", "example", "examples", "enum", "const"]);
const SCHEMA_MAPS = new Set(["properties", "$defs", "definitions", "dependentSchemas"]);

function safeCopy(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(safeCopy);
  if (typeof value !== "object" || value === null) return value;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    if (UNSAFE_KEYWORDS.has(key)) continue;
    if (DATA_KEYS.has(key)) out[key] = v;
    else if (SCHEMA_MAPS.has(key) && typeof v === "object" && v !== null && !Array.isArray(v)) {
      out[key] = Object.fromEntries(Object.entries(v).map(([name, sub]) => [name, safeCopy(sub)]));
    } else out[key] = safeCopy(v);
  }
  return out;
}

// The gateway loads tool rows per request, so cache compiled validators by schema text.
const MAX_CACHED = 500;
const cache = new Map<string, ValidateFunction | null>();

function validatorFor(schema: Record<string, unknown>): ValidateFunction | null {
  const key = JSON.stringify(schema);
  const hit = cache.get(key);
  if (hit !== undefined) {
    cache.delete(key); // refresh LRU position
    cache.set(key, hit);
    return hit;
  }
  let fn: ValidateFunction | null;
  try {
    // Arguments are always one object; reject names the schema does not list.
    const top = safeCopy(schema) as Record<string, unknown>;
    fn = ajv.compile({ ...top, type: "object", additionalProperties: false });
  } catch {
    fn = null;
  }
  if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value!);
  cache.set(key, fn);
  return fn;
}

/** Throws `ToolInputError` when `args` do not match the tool's input schema. */
export function validateToolArguments(schema: Record<string, unknown>, args: unknown): void {
  const validate = validatorFor(schema);
  if (!validate) throw new ToolInputError("This tool's input schema is invalid. Ask the business to fix its API spec.");
  if (validate(args)) return;
  const e = validate.errors?.[0];
  if (!e) throw new ToolInputError("Invalid arguments.");
  const where = e.instancePath ? `"${e.instancePath.slice(1).replace(/\//g, ".")}"` : "arguments";
  if (e.keyword === "additionalProperties") {
    throw new ToolInputError(`Unknown argument "${String(e.params.additionalProperty)}".`);
  }
  if (e.keyword === "required") {
    const missing = String(e.params.missingProperty);
    const path = e.instancePath ? `${e.instancePath.slice(1).replace(/\//g, ".")}.${missing}` : missing;
    throw new ToolInputError(`Missing required argument "${path}".`);
  }
  throw new ToolInputError(`Invalid value for ${where}: ${e.message ?? "does not match the schema"}.`);
}
