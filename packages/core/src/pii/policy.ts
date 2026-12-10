/**
 * Field policy (ADR-7 layer 2): `projects.masking_policy`.
 *
 *   { "rules": [ { "path": "orders[*].tracking_number", "action": "allow" } ] }
 *
 * A path names a place in a JSON response: keys joined by ".", "[*]" for any
 * array element, "*" for any one key and "**" for any depth. A rule may name a
 * tool; without one it applies to every tool. Rules from the spec extension
 * `x-agent-gate-pii` carry `source: "spec"` and are replaced on each upload.
 *
 * When several rules match one field the safest wins: drop, then mask, then allow.
 */

export type PolicyAction = "mask" | "allow" | "drop";
export const POLICY_ACTIONS: readonly PolicyAction[] = ["mask", "allow", "drop"];

export interface PolicyRule {
  path: string;
  action: PolicyAction;
  /** Tool name; omitted = every tool. */
  tool?: string;
  source?: "console" | "spec";
}

export interface MaskingPolicy {
  rules: PolicyRule[];
}

export const EMPTY_POLICY: MaskingPolicy = { rules: [] };
export const MAX_POLICY_RULES = 200;
export const MAX_RULE_PATH = 200;
const MAX_RULE_TOKENS = 30;

export class PolicyError extends Error {}

const SEGMENT = String.raw`(?:[A-Za-z0-9_$@-]+|\*\*?)`;
const PATH_RE = new RegExp(String.raw`^(?:(?:\[\*\])+\.?)?${SEGMENT}(?:\[\*\])*(?:\.${SEGMENT}(?:\[\*\])*)*$`);

/** "a[*].b" → ["a", "[*]", "b"] */
export function pathTokens(path: string): string[] {
  const out: string[] = [];
  for (const part of path.split(".")) {
    const name = part.replace(/(\[\*\])+$/, "");
    if (name) out.push(name);
    for (let i = 0; i < (part.length - name.length) / 3; i++) out.push("[*]");
  }
  return out;
}

/** Returns why a rule path is not valid, or null. */
export function rulePathError(path: string): string | null {
  if (!path) return "Enter a field path.";
  if (path.length > MAX_RULE_PATH) return `A field path can be at most ${MAX_RULE_PATH} characters.`;
  if (!PATH_RE.test(path)) return 'Use field names joined by ".", with [*] for list items (for example orders[*].email).';
  if (pathTokens(path).length > MAX_RULE_TOKENS) return "This field path is too deep.";
  return null;
}

/**
 * Reads a stored policy. Throws PolicyError on anything malformed; callers on
 * the request path fall back to EMPTY_POLICY, which masks the most.
 */
export function parseMaskingPolicy(raw: unknown): MaskingPolicy {
  if (raw === null || raw === undefined) return EMPTY_POLICY;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new PolicyError("The masking policy must be an object.");
  const rules = (raw as { rules?: unknown }).rules ?? [];
  if (!Array.isArray(rules)) throw new PolicyError("The masking policy rules must be a list.");
  if (rules.length > MAX_POLICY_RULES) throw new PolicyError(`A project can have at most ${MAX_POLICY_RULES} masking rules.`);
  return {
    rules: rules.map((r, i): PolicyRule => {
      if (typeof r !== "object" || r === null) throw new PolicyError(`Rule ${i + 1} is not an object.`);
      const { path, action, tool, source } = r as Record<string, unknown>;
      if (typeof path !== "string") throw new PolicyError(`Rule ${i + 1} has no path.`);
      const err = rulePathError(path);
      if (err) throw new PolicyError(`Rule ${i + 1}: ${err}`);
      if (!POLICY_ACTIONS.includes(action as PolicyAction)) throw new PolicyError(`Rule ${i + 1} has an unknown action.`);
      if (tool !== undefined && (typeof tool !== "string" || !tool || tool.length > 128)) {
        throw new PolicyError(`Rule ${i + 1} has an invalid tool name.`);
      }
      if (source !== undefined && source !== "console" && source !== "spec") throw new PolicyError(`Rule ${i + 1} has an unknown source.`);
      return {
        path,
        action: action as PolicyAction,
        ...(tool ? { tool: tool as string } : {}),
        ...(source ? { source: source as PolicyRule["source"] } : {}),
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// Matching. Each rule is a small NFA over path tokens; the walker carries one
// bit set per rule, so a node costs O(rules) however deep it is.
// ---------------------------------------------------------------------------

interface Compiled {
  tokens: string[];
  action: PolicyAction;
}

export interface PolicyMatcher {
  readonly empty: boolean;
  /** States at the response root. */
  start(): number[];
  /** States after stepping into an object key or (`[*]`) an array element. */
  step(states: number[], token: string): number[];
  /** The action for the node these states describe, if any rule matches it. */
  action(states: number[]): PolicyAction | null;
}

const PRIORITY: Record<PolicyAction, number> = { allow: 1, mask: 2, drop: 3 };

function closure(tokens: string[], s: number): number {
  for (let i = 0; i < tokens.length; i++) if (s & (1 << i) && tokens[i] === "**") s |= 1 << (i + 1);
  return s;
}

/** Compiles the rules that apply to one tool. */
export function compilePolicy(policy: MaskingPolicy, toolName?: string): PolicyMatcher {
  const rules: Compiled[] = policy.rules
    .filter((r) => !r.tool || r.tool === toolName)
    .map((r) => ({ tokens: pathTokens(r.path), action: r.action }));
  return {
    empty: rules.length === 0,
    start: () => rules.map((r) => closure(r.tokens, 1)),
    step(states, token) {
      const next = new Array<number>(rules.length);
      for (let r = 0; r < rules.length; r++) {
        const { tokens } = rules[r]!;
        const s = states[r]!;
        let n = 0;
        if (s !== 0) {
          for (let i = 0; i < tokens.length; i++) {
            if (!(s & (1 << i))) continue;
            const t = tokens[i];
            if (t === "**") n |= 1 << i;
            else if (t === token || (t === "*" && token !== "[*]")) n |= 1 << (i + 1);
          }
        }
        next[r] = n === 0 ? 0 : closure(tokens, n);
      }
      return next;
    },
    action(states) {
      let best: PolicyAction | null = null;
      for (let r = 0; r < rules.length; r++) {
        const { tokens, action } = rules[r]!;
        if (states[r]! & (1 << tokens.length) && (!best || PRIORITY[action] > PRIORITY[best])) best = action;
      }
      return best;
    },
  };
}

// ---------------------------------------------------------------------------
// Spec extension: `x-agent-gate-pii: mask | allow | drop` on response schema
// properties becomes rules for that tool.
// ---------------------------------------------------------------------------

const MAX_SPEC_RULES_PER_TOOL = 50;

export function piiRulesFromSchema(schema: unknown, warnings: string[] = [], label = ""): Omit<PolicyRule, "tool">[] {
  const rules: Omit<PolicyRule, "tool">[] = [];
  const seen = new Set<string>();
  const visit = (node: unknown, path: string, depth: number) => {
    if (depth > 16 || typeof node !== "object" || node === null || Array.isArray(node)) return;
    if (rules.length >= MAX_SPEC_RULES_PER_TOOL) return;
    const s = node as Record<string, unknown>;
    const mark = s["x-agent-gate-pii"];
    if (mark !== undefined && path) {
      if (!POLICY_ACTIONS.includes(mark as PolicyAction)) {
        warnings.push(`${label}: x-agent-gate-pii must be mask, allow or drop (at ${path}).`);
      } else if (rulePathError(path)) {
        warnings.push(`${label}: x-agent-gate-pii at "${path}" was skipped because the field name has unusual characters.`);
      } else if (!seen.has(path)) {
        seen.add(path);
        rules.push({ path, action: mark as PolicyAction, source: "spec" });
      }
    }
    if (typeof s.properties === "object" && s.properties !== null) {
      for (const [k, v] of Object.entries(s.properties)) visit(v, path ? `${path}.${k}` : k, depth + 1);
    }
    if (s.items !== undefined) visit(s.items, `${path}[*]`, depth + 1);
    for (const comb of ["allOf", "anyOf", "oneOf"]) {
      const list = s[comb];
      if (Array.isArray(list)) for (const v of list) visit(v, path, depth + 1);
    }
  };
  visit(schema, "", 0);
  return rules;
}
