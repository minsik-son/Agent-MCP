import type { Express, Request, Response } from "express";
import { createMcpExpressApp } from "@modelcontextprotocol/express";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler } from "@modelcontextprotocol/server";
import type { Config } from "./config.ts";
import { buildMcpServer, GATEWAY_VERSION } from "./mcp.ts";
import type { GatewayStore } from "./store.ts";
import { createSafeFetch } from "@agent-gate/core/net";
import type { UpstreamOptions } from "./upstream.ts";

const jsonRpcError = (res: Response, status: number, code: number, message: string) =>
  res.status(status).json({ jsonrpc: "2.0", error: { code, message }, id: null });

export type AppConfig = Pick<
  Config,
  "NODE_ENV" | "HOST" | "ALLOWED_HOSTS" | "ALLOW_PRIVATE_UPSTREAMS" | "UPSTREAM_TIMEOUT_MS" | "UPSTREAM_MAX_RESPONSE_BYTES"
>;

export function createApp(config: AppConfig, store: GatewayStore): Express {
  const upstream: UpstreamOptions = {
    fetcher: createSafeFetch({
      // B-09: plain http only outside production.
      allowHttp: config.NODE_ENV !== "production",
      allowPrivate: config.ALLOW_PRIVATE_UPSTREAMS,
    }),
    timeoutMs: config.UPSTREAM_TIMEOUT_MS,
    maxResponseBytes: config.UPSTREAM_MAX_RESPONSE_BYTES,
  };
  const app = createMcpExpressApp({ host: config.HOST, allowedHosts: config.ALLOWED_HOSTS });

  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok", version: GATEWAY_VERSION });
  });

  // One remote MCP endpoint per project: https://<gateway>/mcp/<project-slug>
  // Stateless: a fresh server per request serves 2026-07-28 clients natively
  // and 2025-era clients through the SDK's stateless legacy fallback, so the
  // gateway scales horizontally without sticky sessions.
  app.post("/mcp/:slug", async (req: Request<{ slug: string }>, res: Response) => {
    // TODO(PR-11): verify the OAuth bearer token and load the end user's consent.
    try {
      const project = await store.findProject(req.params.slug);
      if (!project) return jsonRpcError(res, 404, -32001, "Unknown project");

      const tools = await store.listEnabledTools(project.id);
      const handler = createMcpHandler(() => buildMcpServer(project, tools, upstream), {
        legacy: "stateless",
        onerror: (error) => console.error("[gateway] MCP handler error", error),
      });
      res.on("close", () => void handler.close());
      await toNodeHandler(handler, {
        onerror: (error) => console.error("[gateway] MCP adapter error", error),
      })(req, res, req.body);
    } catch (error) {
      console.error("[gateway] MCP request failed", error);
      if (!res.headersSent) jsonRpcError(res, 500, -32603, "Internal server error");
    }
  });

  // No server-initiated stream or session to delete in stateless mode.
  const methodNotAllowed = (_req: Request, res: Response) => {
    jsonRpcError(res, 405, -32000, "Method not allowed.");
  };
  app.get("/mcp/:slug", methodNotAllowed);
  app.delete("/mcp/:slug", methodNotAllowed);

  return app;
}
