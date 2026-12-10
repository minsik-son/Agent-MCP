/**
 * Per-call approval for write tools (ADR-8, PR-21).
 *
 * A write call is bound to its exact arguments by a hash. The first call
 * creates a pending approval and sends the user to an Agent Gate page (URL
 * elicitation, or a link in a tool error for clients without it). Once the
 * user approves, the same call (same arguments) runs exactly once within 10
 * minutes. Changed arguments need a new approval.
 */
import { createHash } from "node:crypto";
import { activeBoundArgs } from "@agent-gate/core";
import type { GatewayToolRow } from "./store.ts";

/** JSON with object keys sorted, so the same arguments always hash the same. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** The arguments the user approves: what the agent sent, minus subject-bound ones (the gateway fills those). */
export function approvedArgs(tool: GatewayToolRow, args: Record<string, unknown>): Record<string, unknown> {
  const bound = activeBoundArgs(tool.binding, tool.boundParams);
  return Object.fromEntries(Object.entries(args).filter(([k]) => !bound.has(k)));
}

export function argsHash(tool: GatewayToolRow, args: Record<string, unknown>): string {
  return createHash("sha256").update(`agent-gate/approval/v1\n${tool.id}\n${canonicalJson(approvedArgs(tool, args))}`).digest("hex");
}

export interface ApprovalPort {
  /** Takes an approved, unused, unexpired approval for exactly this call; returns its id. */
  consume(tool: GatewayToolRow, hash: string): Promise<string | null>;
  /** Creates (or reuses) the pending approval; returns the page the user must open. */
  request(tool: GatewayToolRow, hash: string, args: Record<string, unknown>): Promise<{ id: string; url: string }>;
}

export class ApprovalError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}
