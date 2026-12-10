import type { Express, Request, Response } from "express";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Config } from "./config.ts";
import { buildMcpServer, GATEWAY_VERSION } from "./mcp.ts";
import type { ProjectStore } from "./projects.ts";

const jsonRpcError = (res: Response, status: number, code: number, message: string) =>
  res.status(status).json({ jsonrpc: "2.0", error: { code, message }, id: null });

export function createApp(config: Pick<Config, "HOST" | "ALLOWED_HOSTS">, projects: ProjectStore): Express {
  const app = createMcpExpressApp({ host: config.HOST, allowedHosts: config.ALLOWED_HOSTS });

  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok", version: GATEWAY_VERSION });
  });

  // One remote MCP endpoint per project: https://<gateway>/mcp/<project-slug>
  // Stateless Streamable HTTP: a fresh server + transport per request, so the
  // gateway scales horizontally without sticky sessions.
  app.post("/mcp/:slug", async (req: Request<{ slug: string }>, res: Response) => {
    // TODO(week 3): verify the OAuth bearer token and load the end user's consent.
    try {
      const project = await projects.findBySlug(req.params.slug);
      if (!project) return jsonRpcError(res, 404, -32001, "Unknown project");

      const server = buildMcpServer(project);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error("[gateway] MCP request failed", error);
      if (!res.headersSent) jsonRpcError(res, 500, -32603, "Internal server error");
    }
  });

  // Stateless mode has no server-initiated stream or session to delete.
  const methodNotAllowed = (_req: Request, res: Response) => {
    jsonRpcError(res, 405, -32000, "Method not allowed.");
  };
  app.get("/mcp/:slug", methodNotAllowed);
  app.delete("/mcp/:slug", methodNotAllowed);

  return app;
}
