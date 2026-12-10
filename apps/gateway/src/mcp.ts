import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { GatewayProject } from "./projects.ts";

export const GATEWAY_VERSION = "0.1.0";

/**
 * Builds the MCP server for one project.
 *
 * Week 1: a single built-in `gateway_status` tool proves the transport works.
 * Week 2 replaces this with the tools generated from the project's OpenAPI spec
 * (rows in `public.tools` where enabled = true).
 */
export function buildMcpServer(project: GatewayProject): McpServer {
  const server = new McpServer({
    name: `agent-gate:${project.slug}`,
    version: GATEWAY_VERSION,
  });

  server.registerTool(
    "gateway_status",
    {
      title: "Gateway status",
      description: `Check that the Agent Gate connection for ${project.name} is working.`,
      annotations: { readOnlyHint: true },
    },
    async () => ({
      content: [
        {
          type: "text",
          text: JSON.stringify({ project: project.slug, status: "ok", version: GATEWAY_VERSION }),
        },
      ],
    }),
  );

  return server;
}
