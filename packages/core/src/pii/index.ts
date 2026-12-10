/**
 * PII masking v2 (ADR-7). Runs on every upstream response before it reaches
 * the agent, in four deterministic layers:
 *
 *   1. key names   — `phone`, `card`, `email`… mask the value whatever it is (numbers too)
 *   2. field policy — the project's mask / allow / drop rules by response path
 *   3. value patterns — email, card, SIN, SSN, RRN, phone, each with a validator
 *   4. object keys  — a key that is itself an email or phone number is masked
 *
 * Inside an `allow` field, layer 1 and the allowable patterns are off, but
 * card, SIN, SSN and RRN numbers are still masked (NEVER_ALLOWED).
 *
 * If masking fails or runs over its time budget it throws PiiMaskingError and
 * the caller must not return the original (fail closed).
 */
import { findPii } from "./detect.ts";
import { keyKind } from "./keys.ts";
import { bump, NEVER_ALLOWED, type MaskCounts, type PiiKind } from "./kinds.ts";
import { compilePolicy, EMPTY_POLICY, type MaskingPolicy } from "./policy.ts";

export * from "./kinds.ts";
export { findPii, luhn, type Span } from "./detect.ts";
export { keyKind } from "./keys.ts";
export * from "./policy.ts";

/** Strings longer than this are cut (after masking the kept part) so one huge value can't stall the gateway. */
export const MAX_MASKED_STRING = 64 * 1024;
export const TRUNCATED_MARKER = "[TRUNCATED]";
/** ADR-7: masking that takes longer than this is treated as a failure. */
export const MASK_BUDGET_MS = 200;
export const FIELD_MASK = "[REDACTED]";

export class PiiMaskingError extends Error {}

export interface MaskResult<T> {
  value: T;
  /** How many values were masked, by kind. Stored in the audit log. */
  counts: MaskCounts;
}

export interface MaskOptions {
  policy?: MaskingPolicy;
  /** The tool whose response this is; rules naming another tool are skipped. */
  tool?: string;
  budgetMs?: number;
  /** For tests. */
  now?: () => number;
}

/** Masks the PII patterns in one string. In `allow` mode only NEVER_ALLOWED kinds. */
export function maskText(input: string, counts: MaskCounts = {}, allow = false): string {
  const truncated = input.length > MAX_MASKED_STRING;
  const text = truncated ? input.slice(0, MAX_MASKED_STRING) : input;
  const spans = findPii(text, allow ? NEVER_ALLOWED : undefined);
  let out = "";
  let copied = 0;
  for (const s of spans) {
    out += text.slice(copied, s.start) + s.replacement;
    copied = s.end;
    bump(counts, s.kind);
  }
  out += text.slice(copied);
  return truncated ? out + TRUNCATED_MARKER : out;
}

const DROP = Symbol("drop");

/** Deep-masks a JSON-like value. Throws PiiMaskingError on failure or timeout. */
export function maskPii<T>(value: T, opts: MaskOptions = {}): MaskResult<T> {
  const counts: MaskCounts = {};
  const now = opts.now ?? (() => performance.now());
  const budget = opts.budgetMs ?? MASK_BUDGET_MS;
  const started = now();
  const matcher = compilePolicy(opts.policy ?? EMPTY_POLICY, opts.tool);
  let work = 0;

  const charge = (units: number) => {
    work += units;
    if (work >= 256) {
      work = 0;
      if (now() - started > budget) throw new PiiMaskingError("PII masking ran over its time budget.");
    }
  };

  const keyMask = (kind: PiiKind) => {
    bump(counts, kind);
    return `[REDACTED:${kind}]`;
  };

  // `states` is the policy position of this node; `allow` and `kind` are inherited from ancestors.
  const walk = (v: unknown, states: number[], allow: boolean, kind: PiiKind | null): unknown => {
    charge(1);
    if (!matcher.empty) {
      const action = matcher.action(states);
      if (action === "drop") return DROP;
      if (action === "mask") {
        if (v === null || v === undefined) return v;
        bump(counts, "field");
        return FIELD_MASK;
      }
      if (action === "allow") {
        allow = true;
        if (kind && !NEVER_ALLOWED.has(kind)) kind = null;
      }
    }

    if (typeof v === "string") {
      charge(Math.ceil(v.length / 1024));
      // Card, SIN, SSN and RRN are numbers: a "card_brand" of "visa" is not one.
      if (kind && v !== "" && (!NEVER_ALLOWED.has(kind) || /\d/.test(v))) return keyMask(kind);
      return maskText(v, counts, allow);
    }
    if (typeof v === "number") {
      // B-10: numbers carry phone and card numbers too.
      if (kind) return keyMask(kind);
      if (!Number.isInteger(v) || Math.abs(v) < 1e8) return v;
      const text = String(v);
      const masked = maskText(text, counts, allow);
      return masked === text ? v : masked;
    }
    if (Array.isArray(v)) {
      const child = matcher.empty ? states : matcher.step(states, "[*]");
      const out: unknown[] = [];
      for (const item of v) {
        const m = walk(item, child, allow, kind);
        if (m !== DROP) out.push(m);
      }
      return out;
    }
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v)) {
        const child = matcher.empty ? states : matcher.step(states, k);
        let childKind = keyKind(k) ?? kind;
        if (allow && childKind && !NEVER_ALLOWED.has(childKind)) childKind = null;
        const m = walk(val, child, allow, childKind);
        if (m === DROP) continue;
        // Layer 4: the key itself may be an email or phone number (B-10).
        let key = maskText(k, counts, allow);
        if (key !== k) {
          const base = key;
          for (let n = 2; Object.hasOwn(out, key); n++) key = `${base}#${n}`;
        }
        out[key] = m;
      }
      return out;
    }
    return v;
  };

  try {
    const masked = walk(value, matcher.empty ? [] : matcher.start(), false, null);
    if (now() - started > budget) throw new PiiMaskingError("PII masking ran over its time budget.");
    return { value: (masked === DROP ? null : masked) as T, counts };
  } catch (e) {
    if (e instanceof PiiMaskingError) throw e;
    throw new PiiMaskingError(`PII masking failed (${(e as Error).name}).`);
  }
}
