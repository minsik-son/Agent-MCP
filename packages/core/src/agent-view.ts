/**
 * The exact tool definition an agent receives in `tools/list`. The gateway
 * serves it and the console previews it from the same function, so what the
 * business reviews is what agents see (ADR-8, B-14).
 */
import type { OperationBinding } from "./openapi.ts";
import { MAX_TOOL_DESCRIPTION, sanitizeDescription, sanitizeSchema } from "./sanitize.ts";
import { activeBoundArgs, stripBoundArgs, type BoundParam } from "./subject.ts";
import type { ToolAccess } from "./types.ts";

export interface AgentToolSource {
  name: string;
  description: string | null;
  method: string;
  path: string;
  inputSchema: Record<string, unknown>;
  access: ToolAccess;
  /** With boundParams, arguments the gateway fills from the signed-in user are hidden (ADR-14). */
  binding?: OperationBinding;
  boundParams?: readonly BoundParam[];
}

export interface AgentToolView {
  name: string;
  description: string;
  inputSchema: Record<string, unknown> & { type: "object" };
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: true };
}

export function toAgentTool(t: AgentToolSource): AgentToolView {
  return {
    name: t.name,
    // Rows stored before PR-07 are cleaned here too (cleaning is idempotent).
    description: sanitizeDescription(t.description, MAX_TOOL_DESCRIPTION) ?? `${t.method} ${t.path}`,
    inputSchema: {
      ...sanitizeSchema(t.binding ? stripBoundArgs(t.inputSchema, activeBoundArgs(t.binding, t.boundParams)) : t.inputSchema),
      type: "object",
    },
    annotations: {
      readOnlyHint: t.access === "read",
      destructiveHint: t.method === "DELETE",
      openWorldHint: true,
    },
  };
}
