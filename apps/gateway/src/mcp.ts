import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { buildUpstreamRequest, ToolInputError } from "@agent-gate/core";
import type { GatewayProject, GatewayToolRow } from "./store.ts";
import { callUpstream, UpstreamError, type UpstreamOptions } from "./upstream.ts";

export const GATEWAY_VERSION = "0.2.0";

const STATUS_TOOL = "gateway_status";

const errorResult = (text: string): CallToolResult => ({ isError: true, content: [{ type: "text", text }] });

/**
 * Builds the MCP server for one project from the tools the business enabled.
 * Until at least one tool is enabled, a built-in `gateway_status` tool lets
 * people check that the connection works.
 */
export function buildMcpServer(
  project: GatewayProject,
  tools: GatewayToolRow[],
  upstream: UpstreamOptions,
): Server {
  const server = new Server(
    { name: `agent-gate:${project.slug}`, version: GATEWAY_VERSION },
    { capabilities: { tools: {} } },
  );
  const byName = new Map(tools.map((t) => [t.name, t]));

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    if (tools.length === 0) {
      return {
        tools: [
          {
            name: STATUS_TOOL,
            title: "Gateway status",
            description: `Check that the Agent Gate connection for ${project.name} is working.`,
            inputSchema: { type: "object", properties: {} },
            annotations: { readOnlyHint: true },
          },
        ],
      };
    }
    return {
      tools: tools.map(
        (t): Tool => ({
          name: t.name,
          description: t.description ?? `${t.method} ${t.path}`,
          inputSchema: { ...t.inputSchema, type: "object" },
          annotations: {
            readOnlyHint: t.access === "read",
            destructiveHint: t.method === "DELETE",
            openWorldHint: true,
          },
        }),
      ),
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (req): Promise<CallToolResult> => {
    const { name, arguments: args = {} } = req.params;

    if (name === STATUS_TOOL && tools.length === 0) {
      return {
        content: [
          { type: "text", text: JSON.stringify({ project: project.slug, status: "ok", version: GATEWAY_VERSION }) },
        ],
      };
    }

    const tool = byName.get(name);
    if (!tool) return errorResult(`Unknown tool "${name}".`);
    if (!project.upstreamBaseUrl) return errorResult("This project has no API base URL configured yet.");

    // TODO(week 3): check the end user's consent covers this tool and attach their credentials.
    try {
      const request = buildUpstreamRequest(project.upstreamBaseUrl, tool, args);
      const result = await callUpstream(request, upstream);
      const text = typeof result.body === "string" ? result.body : JSON.stringify(result.body, null, 2);
      // TODO(week 4): write an audit_logs row (status, latency, result.masked counts).
      return result.ok
        ? { content: [{ type: "text", text }] }
        : errorResult(`The API returned HTTP ${result.status}.\n${text}`);
    } catch (e) {
      if (e instanceof ToolInputError || e instanceof UpstreamError) return errorResult(e.message);
      console.error("[gateway] tool call failed", e);
      return errorResult("The tool call failed inside the gateway.");
    }
  });

  return server;
}
