import { Server, type CallToolResult, type Tool } from "@modelcontextprotocol/server";
import { buildUpstreamRequest, toAgentTool, ToolInputError } from "@agent-gate/core";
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
  credentials(tool: GatewayToolRow): Promise<Record<string, string>>;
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

  server.setRequestHandler("tools/call", async (req): Promise<CallToolResult> => {
    const { name, arguments: args = {} } = req.params;

    if (name === STATUS_TOOL && tools.length === 0) {
      return {
        content: [
          { type: "text", text: JSON.stringify({ project: project.slug, status: "ok", version: GATEWAY_VERSION }) },
        ],
      };
    }

    const tool = byName.get(name);
    if (!tool) {
      // D-3 step 5: a tool the project has but this user did not allow is a tool error, not a call.
      // TODO(PR-14): audit as denied (tool_not_granted).
      if (project.tools.some((t) => t.name === name)) return errorResult(`You have not allowed this assistant to use "${name}".`);
      return errorResult(`Unknown tool "${name}".`);
    }
    if (!project.upstreamBaseUrl) return errorResult("This project has no API base URL configured yet.");

    try {
      const request = buildUpstreamRequest(project.upstreamBaseUrl, tool, args, { subject: caller.subject });
      let credentials: Record<string, string>;
      try {
        credentials = await caller.credentials(tool);
      } catch (e) {
        console.error("[gateway] could not prepare credentials", { project: project.slug, error: (e as Error).message });
        return errorResult("The gateway could not prepare the request to the API.");
      }
      Object.assign(request.headers, credentials);
      const result = await callUpstream(request, upstream, { policy: project.maskingPolicy, tool: tool.name });
      // TODO(PR-14): write an audit_logs row (status, latency, result.masked counts).
      if (!result.ok) return errorResult(upstreamErrorText(result.status, result.body));
      const text = typeof result.body === "string" ? result.body : JSON.stringify(result.body, null, 2);
      return { content: [{ type: "text", text }] };
    } catch (e) {
      if (e instanceof ToolInputError || e instanceof UpstreamError) return errorResult(e.message);
      console.error("[gateway] tool call failed", e);
      return errorResult("The tool call failed inside the gateway.");
    }
  });

  return server;
}
