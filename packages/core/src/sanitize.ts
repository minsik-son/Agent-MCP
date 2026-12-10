/**
 * Cleans text that agents will read (ADR-8, B-14).
 *
 * Tool and parameter descriptions come from the business's OpenAPI spec and
 * go straight into the model's context, so they are a channel for tool
 * poisoning. Before a description is stored we remove what a person reviewing
 * it in the console could not see or would not expect to be acted on:
 * control characters, zero-width and bidi characters, links and URLs. Then we
 * cap the length.
 */

export const MAX_TOOL_DESCRIPTION = 300;
export const MAX_PARAM_DESCRIPTION = 120;

// C0/C1 controls except tab and newline, plus DEL.
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;
// Zero-width, word joiner, invisible operators, BOM, soft hyphen, Mongolian vowel separator,
// and the bidi embedding/override/isolate controls (LRM, RLM, ALM included).
const INVISIBLE = /[­؜᠎​-‏‪-‮⁠-⁤⁦-⁯﻿]/g;
// Unicode "tag" characters (U+E0000–U+E007F) can hide ASCII text from people.
const TAGS = /[\u{E0000}-\u{E007F}]/gu;
// [text](url) and ![alt](url): keep the visible text only.
const MARKDOWN_LINK = /!?\[([^\]\n]{0,200})\]\([^)\n]{0,2000}\)/g;
// <https://...> autolinks, then bare URLs and www. hosts.
const AUTOLINK = /<(?:[a-z][a-z0-9+.-]{1,20}:|www\.)[^>\s]{0,2000}>/gi;
const URL_LIKE = /\b(?:[a-z][a-z0-9+.-]{1,20}:\/\/|www\.|mailto:|data:|javascript:)[^\s<>"'`)\]]*/gi;

/** Removes invisible characters only. Used for any text shown to agents. */
export function stripInvisible(text: string): string {
  return text.replace(CONTROL, "").replace(INVISIBLE, "").replace(TAGS, "");
}

/**
 * Returns the cleaned description, or null when nothing readable is left.
 * The result is at most `max` characters (Unicode code points).
 */
export function sanitizeDescription(text: string | null | undefined, max: number): string | null {
  if (typeof text !== "string") return null;
  // Bound the work on huge inputs before running any pattern.
  let s = stripInvisible(text.slice(0, 20_000).normalize("NFC"));
  s = s.replace(MARKDOWN_LINK, "$1").replace(AUTOLINK, "").replace(URL_LIKE, "");
  s = s
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const chars = Array.from(s);
  if (chars.length > max) s = chars.slice(0, max).join("").trimEnd();
  return s.length ? s : null;
}

// Keys whose values are data, not schemas: never rewrite them.
const DATA_KEYS = new Set(["default", "example", "examples", "enum", "const"]);
// Keys whose values map names to schemas: a property may be called "default".
const SCHEMA_MAPS = new Set(["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"]);

/**
 * Returns a copy of a JSON schema with every `description` and `title`
 * annotation cleaned and capped at the parameter limit. Data values such as
 * `default` or `enum` are left as they are.
 */
export function sanitizeSchema<T>(schema: T, max = MAX_PARAM_DESCRIPTION): T {
  return clean(schema, max) as T;
}

function clean(value: unknown, max: number): unknown {
  if (Array.isArray(value)) return value.map((v) => clean(v, max));
  if (typeof value !== "object" || value === null) return value;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    if ((key === "description" || key === "title") && typeof v === "string") {
      const cleaned = sanitizeDescription(v, max);
      if (cleaned) out[key] = cleaned;
    } else if (DATA_KEYS.has(key)) {
      out[key] = v;
    } else if (SCHEMA_MAPS.has(key) && typeof v === "object" && v !== null && !Array.isArray(v)) {
      out[key] = Object.fromEntries(Object.entries(v).map(([name, sub]) => [name, clean(sub, max)]));
    } else {
      out[key] = clean(v, max);
    }
  }
  return out;
}
