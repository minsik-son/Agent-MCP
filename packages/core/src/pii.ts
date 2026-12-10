/**
 * Rule-based PII masking (MVP). Runs on upstream API responses before they
 * are returned to the agent. Week 3 wires this into the gateway; it lives
 * here now so both apps share one implementation.
 */

export type PiiKind = "email" | "phone" | "card" | "sin" | "ssn" | "krRrn";

interface Rule {
  kind: PiiKind;
  pattern: RegExp;
  mask: (match: string) => string;
}

/** Strings longer than this are cut (after masking the kept part) so one huge value can't stall the gateway. */
export const MAX_MASKED_STRING = 64 * 1024;
export const TRUNCATED_MARKER = "[TRUNCATED]";

const LOCAL_CHAR = /[A-Za-z0-9._%+-]/;
const DOMAIN_CHAR = /[A-Za-z0-9.-]/;

/**
 * Linear-time email masking. A single regex like /[...]+@[...]+\.[a-z]{2,}/
 * backtracks quadratically on long strings without "@" (B-03), so this scans
 * outward from each "@" instead.
 */
function maskEmails(input: string, counts: MaskResult<unknown>["counts"]): string {
  if (!input.includes("@")) return input;
  let out = "";
  let copied = 0; // input[0, copied) is already in `out`
  let at = input.indexOf("@");
  while (at !== -1) {
    let start = at;
    while (start > copied && LOCAL_CHAR.test(input[start - 1]!)) start--;
    let end = at + 1;
    while (end < input.length && DOMAIN_CHAR.test(input[end]!)) end++;
    // Trim trailing dots/dashes, then require "<label>.<tld of 2+ letters>".
    while (end > at + 1 && /[.-]/.test(input[end - 1]!)) end--;
    const domain = input.slice(at + 1, end);
    const valid = start < at && /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/.test(domain);
    if (valid) {
      out += input.slice(copied, start) + "[REDACTED:email]";
      copied = end;
      counts.email = (counts.email ?? 0) + 1;
    }
    at = input.indexOf("@", Math.max(at + 1, copied));
  }
  return out + input.slice(copied);
}

const keepLast = (n: number) => (m: string) => {
  const digits = m.replace(/\D/g, "");
  return `[REDACTED:${"*".repeat(Math.max(digits.length - n, 0))}${digits.slice(-n)}]`;
};

// Emails are handled by maskEmails() first. Order matters: fixed-format ids run
// before the generic card and phone rules.
const RULES: Rule[] = [
  // Korean resident registration number: YYMMDD-NNNNNNN
  { kind: "krRrn", pattern: /\b\d{6}-[1-4]\d{6}\b/g, mask: () => "[REDACTED:rrn]" },
  // US SSN: 123-45-6789
  { kind: "ssn", pattern: /\b\d{3}-\d{2}-\d{4}\b/g, mask: () => "[REDACTED:ssn]" },
  // Canadian SIN: 123-456-789 or 123 456 789
  { kind: "sin", pattern: /\b\d{3}[- ]\d{3}[- ]\d{3}\b/g, mask: () => "[REDACTED:sin]" },
  // Payment card: 13-19 digits, optionally separated by spaces or dashes.
  { kind: "card", pattern: /\b(?:\d[ -]?){12,18}\d\b/g, mask: keepLast(4) },
  // Phone: North American (+1) and Korean mobile (010-1234-5678).
  {
    kind: "phone",
    pattern: /(?:\+?1[ .-]?)?\(?\b\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b|\b01[016789]-?\d{3,4}-?\d{4}\b/g,
    mask: () => "[REDACTED:phone]",
  },
];

export interface MaskResult<T> {
  value: T;
  /** How many values were masked, by kind. Stored in the audit log. */
  counts: Partial<Record<PiiKind, number>>;
}

export function maskText(input: string, counts: MaskResult<unknown>["counts"] = {}): string {
  const truncated = input.length > MAX_MASKED_STRING;
  let out = maskEmails(truncated ? input.slice(0, MAX_MASKED_STRING) : input, counts);
  for (const rule of RULES) {
    out = out.replace(rule.pattern, (m) => {
      counts[rule.kind] = (counts[rule.kind] ?? 0) + 1;
      return rule.mask(m);
    });
  }
  return truncated ? out + TRUNCATED_MARKER : out;
}

/** Deep-masks every string inside a JSON-like value. */
export function maskPii<T>(value: T): MaskResult<T> {
  const counts: MaskResult<T>["counts"] = {};
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return maskText(v, counts);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.entries(v).map(([k, val]) => [k, walk(val)]));
    }
    return v;
  };
  return { value: walk(value) as T, counts };
}
