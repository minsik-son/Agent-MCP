/**
 * Subject-bound parameters (ADR-14, B-02).
 *
 * Many APIs trust an id in the request (`/users/{userId}/orders`) even when
 * they also check who is calling. A parameter bound to the subject is hidden
 * from the agent and always filled by the gateway with the signed-in user's
 * id in the business's system (`end_users.external_subject`).
 */
import type { OperationBinding, ParamBinding } from "./openapi.ts";

/** Stored in `tools.bound_params`. */
export interface BoundParam {
  /** The tool argument (see OperationBinding.params[].arg). */
  arg: string;
  bound: "subject";
}

/** Parameter names suggested for binding when a spec is uploaded (ADR-14). */
export const SUBJECT_PARAM_NAMES = ["userId", "user_id", "customerId", "customer_id", "accountId", "account_id", "me"];

/** Path, query and header parameters that look like "the current user's id". */
export function subjectParamCandidates(binding: OperationBinding): ParamBinding[] {
  return binding.params.filter((p) => SUBJECT_PARAM_NAMES.includes(p.name));
}

/** Bound args that still exist in the binding (a re-uploaded spec may drop one). Body fields cannot be bound. */
export function activeBoundArgs(binding: OperationBinding, bound: readonly BoundParam[] | undefined): Set<string> {
  const params = new Set(binding.params.map((p) => p.arg));
  return new Set((bound ?? []).filter((b) => b.bound === "subject" && params.has(b.arg)).map((b) => b.arg));
}

/** The input schema without the bound arguments: what the agent sees and what its arguments are checked against. */
export function stripBoundArgs(schema: Record<string, unknown>, args: Set<string>): Record<string, unknown> {
  if (!args.size) return schema;
  const properties = { ...((schema.properties as Record<string, unknown> | undefined) ?? {}) };
  for (const a of args) delete properties[a];
  const required = Array.isArray(schema.required) ? (schema.required as string[]).filter((r) => !args.has(r)) : undefined;
  const out: Record<string, unknown> = { ...schema, properties };
  if (required) {
    if (required.length) out.required = required;
    else delete out.required;
  }
  return out;
}
