import { inputRequired, inputResponse, Server, type CallToolResult, type InputRequiredResult, type Tool } from "@modelcontextprotocol/server";
import { buildUpstreamRequest, toAgentTool, ToolInputError } from "@agent-gate/core";
import { randomUUID } from "node:crypto";
import type { MaskCounts } from "@agent-gate/core";
import { ApprovalError, argsHash, type ApprovalPort } from "./approval.ts";
import { safeToolName, type AuditReason, type AuditStatus } from "./audit.ts";
import type { GatewayProject, GatewayToolRow } from "./store.ts";
import { callUpstream, UpstreamError, type UpstreamOptions } from "./upstream.ts";

export const GATEWAY_VERSION = "0.3.0";

const STATUS_TOOL = "gateway_status";

/**
 * ADR-9: tool lists are per end user (consent decides what they may see), so
 * they may only be cached by the requesting client, and only briefly.
 */
export const TOOLS_LIST_CACHE = { ttlMs: 30_000, cacheScope: "private" } as const;

const errorResult = (text: string): CallToolResult => ({ isError: true, content: [{ type: "text", text }] });

const toMcpTool = (t: GatewayToolRow): Tool => toAgentTool(t);

/** B-21: error bodies go back to the agent only as JSON, at most 2 KB. */
export const MAX_ERROR_BODY_CHARS = 2048;

export function upstreamErrorText(status: number, body: unknown): string {
  const head = `The API returned HTTP ${status}.`;
  if (typeof body === "string" || body === null || body === undefined) return head;
  const json = JSON.stringify(body);
  return json.length > MAX_ERROR_BODY_CHARS ? `${head}\n${json.slice(0, MAX_ERROR_BODY_CHARS)}…` : `${head}\n${json}`;
}

/**
 * Builds the MCP server for one request: `tools` are the ones this end user
 * allowed (enabled ∩ consented ∩ read, see app.ts). A fresh instance serves
 * each request (stateless), for both the 2026-07-28 protocol and 2025-era
 * clients. With no allowed tools, a built-in `gateway_status` tool lets people
 * check that the connection works.
 */
export interface Caller {
  /** end_users.external_subject: fills subject-bound arguments (ADR-14). */
  subject: string;
  /** Headers proving who the call is for (ADR-2); they override any header the request already has. */
  credentials(tool: GatewayToolRow, requestId: string): Promise<Record<string, string>>;
  /** Queues one audit row for a tool call (ADR-13). Never pass values: codes and counts only. */
  audit(entry: CallAudit): void;
  /** Per-call approval for write tools (PR-21). */
  approvals: ApprovalPort;
  /** Takes one call from the consent's and the project's limits (PR-17): null if allowed, else seconds to wait. */
  rateLimit(): number | null;
}

/** The key under which the approval link travels in an input_required result. */
const APPROVE_KEY = "approve";

/** What a tool call adds to an audit row; the app fills in project, consent, user and client. */
export interface CallAudit {
  requestId: string;
  toolId: string | null;
  toolName: string;
  access: "read" | "write" | null;
  status: AuditStatus;
  reason: AuditReason | null;
  httpStatus: number | null;
  latencyMs: number;
  upstreamMs: number | null;
  responseBytes: number | null;
  maskedCounts: MaskCounts;
}

export function buildMcpServer(
  project: GatewayProject,
  tools: GatewayToolRow[],
  upstream: UpstreamOptions,
  caller: Caller,
): Server {
  const server = new Server(
    { name: `agent-gate:${project.slug}`, version: GATEWAY_VERSION },
    {
      capabilities: { tools: {} },
      cacheHints: { "tools/list": TOOLS_LIST_CACHE },
    },
  );
  const byName = new Map(tools.map((t) => [t.name, t]));
  // Sorted so that every instance returns the same list (stable for caching).
  const listed: Tool[] =
    tools.length === 0
      ? [
          {
            name: STATUS_TOOL,
            title: "Gateway status",
            description: `Check that the Agent Gate connection for ${project.name} is working.`,
            inputSchema: { type: "object", properties: {} },
            annotations: { readOnlyHint: true },
          },
        ]
      : tools.map(toMcpTool).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  server.setRequestHandler("tools/list", async () => ({ tools: listed }));

  server.setRequestHandler("tools/call", async (req, ctx): Promise<CallToolResult | InputRequiredResult> => {
    const { name, arguments: args = {} } = req.params;
    const requestId = randomUUID();
    const started = performance.now();
    const tool = byName.get(name);

    // D-3 step 12: exactly one audit row per call, whatever the outcome.
    const finish = <R extends CallToolResult | InputRequiredResult>(
      result: R,
      status: AuditStatus,
      reason: AuditReason | null,
      extra: Partial<Pick<CallAudit, "httpStatus" | "upstreamMs" | "responseBytes" | "maskedCounts">> = {},
    ): R => {
      caller.audit({
        requestId,
        toolId: tool?.id ?? null,
        toolName: tool?.name ?? safeToolName(name),
        access: tool?.access ?? (name === STATUS_TOOL ? "read" : null),
        status,
        reason,
        httpStatus: extra.httpStatus ?? null,
        latencyMs: Math.round(performance.now() - started),
        upstreamMs: extra.upstreamMs ?? null,
        responseBytes: extra.responseBytes ?? null,
        maskedCounts: extra.maskedCounts ?? {},
      });
      return result;
    };

    if (name === STATUS_TOOL && tools.length === 0) {
      return finish(
        { content: [{ type: "text", text: JSON.stringify({ project: project.slug, status: "ok", version: GATEWAY_VERSION }) }] },
        "ok",
        null,
      );
    }

    if (!tool) {
      // D-3 step 5: a tool the project has but this user did not allow is a tool error, not a call.
      if (project.tools.some((t) => t.name === name)) {
        return finish(errorResult(`You have not allowed this assistant to use "${name}".`), "denied", "tool_not_granted");
      }
      return finish(errorResult(`Unknown tool "${safeToolName(name)}".`), "denied", "unknown_tool");
    }
    if (!project.upstreamBaseUrl) return finish(errorResult("This project has no API base URL configured yet."), "error", "no_base_url");

    // D-3 step 6: limits are checked before anything is built or sent.
    const wait = caller.rateLimit();
    if (wait !== null) {
      return finish(errorResult(`Too many requests. Try again in ${wait} seconds.`), "denied", "rate_limited");
    }

    try {
      const request = buildUpstreamRequest(project.upstreamBaseUrl, tool, args, { subject: caller.subject });

      // ADR-8: a write call runs only after the user approved these exact arguments, and only once.
      let approvalId: string | null = null;
      if (tool.access === "write") {
        const hash = argsHash(tool, args);
        approvalId = await caller.approvals.consume(tool, hash);
        if (!approvalId) {
          let pending: { id: string; url: string };
          try {
            pending = await caller.approvals.request(tool, hash, args);
          } catch (e) {
            if (!(e instanceof ApprovalError)) throw e;
            if (e.code === "too_many_pending") {
              return finish(errorResult("Too many actions are waiting for approval. Approve or let them expire, then try again."), "denied", "approval_limit");
            }
            return finish(errorResult(`You have not allowed this assistant to use "${tool.name}".`), "denied", "tool_not_granted");
          }
          const answer = inputResponse(ctx.mcpReq.inputResponses, APPROVE_KEY);
          if (answer.kind === "elicit" && answer.action !== "accept") {
            return finish(errorResult("The user did not approve this action, so it was not carried out."), "denied", "approval_declined");
          }
          const caps = (ctx.mcpReq.envelope as Record<string, unknown> | undefined)?.["io.modelcontextprotocol/clientCapabilities"] as
            | { elicitation?: { url?: unknown } }
            | undefined;
          const message = `Approve "${tool.name}" for ${project.name}. Nothing happens until you approve it.`;
          if (caps?.elicitation?.url !== undefined && answer.kind === "missing") {
            return finish(inputRequired({ inputRequests: { [APPROVE_KEY]: inputRequired.elicitUrl({ message, url: pending.url }) } }), "denied", "approval_required");
          }
          // Clients without URL elicitation (and a retry the user has not approved yet) get the link in a tool error.
          return finish(
            errorResult(
              `This action needs the user's approval before it runs. Ask the user to open ${pending.url} and approve it (the link works for 10 minutes), then call "${tool.name}" again with the same arguments.`,
            ),
            "denied",
            "approval_required",
          );
        }
      }

      let credentials: Record<string, string>;
      try {
        credentials = await caller.credentials(tool, requestId);
      } catch (e) {
        console.error("[gateway] could not prepare credentials", { project: project.slug, error: (e as Error).name });
        return finish(errorResult("The gateway could not prepare the request to the API."), "error", "credentials_failed");
      }
      Object.assign(request.headers, credentials);
      if (approvalId) request.headers["idempotency-key"] = approvalId;
      const result = await callUpstream(request, upstream, { policy: project.maskingPolicy, tool: tool.name });
      const extra = {
        httpStatus: result.status,
        upstreamMs: result.upstreamMs,
        responseBytes: result.responseBytes,
        maskedCounts: result.masked,
      };
      if (!result.ok) return finish(errorResult(upstreamErrorText(result.status, result.body)), "error", "upstream_http_error", extra);
      const text = typeof result.body === "string" ? result.body : JSON.stringify(result.body, null, 2);
      return finish({ content: [{ type: "text", text }] }, "ok", null, extra);
    } catch (e) {
      if (e instanceof ToolInputError) return finish(errorResult(e.message), "error", "invalid_arguments");
      if (e instanceof UpstreamError) return finish(errorResult(e.message), "error", e.code, { httpStatus: e.httpStatus });
      console.error("[gateway] tool call failed", { project: project.slug, error: (e as Error).name });
      return finish(errorResult("The tool call failed inside the gateway."), "error", "internal_error");
    }
  });

  return server;
}
