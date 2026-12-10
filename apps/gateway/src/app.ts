import type { Express, Request, Response } from "express";
import type { JWTVerifyGetKey } from "jose";
import { createMcpExpressApp } from "@modelcontextprotocol/express";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler } from "@modelcontextprotocol/server";
import type { Config } from "./config.ts";
import { buildMcpServer, GATEWAY_VERSION } from "./mcp.ts";
import { AuthError, createTokenVerifier, READ_SCOPE, remoteJwks, resourceUrl, wwwAuthenticate } from "./auth.ts";
import { TtlCache } from "./cache.ts";
import type { GatewayConsent, GatewayProject, GatewayStore, GatewayToolRow } from "./store.ts";
import { createSafeFetch } from "@agent-gate/core/net";
import type { UpstreamOptions } from "./upstream.ts";

const jsonRpcError = (res: Response, status: number, code: number, message: string) =>
  res.status(status).json({ jsonrpc: "2.0", error: { code, message }, id: null });

export type AppConfig = Pick<
  Config,
  | "NODE_ENV"
  | "HOST"
  | "ALLOWED_HOSTS"
  | "ALLOW_PRIVATE_UPSTREAMS"
  | "UPSTREAM_TIMEOUT_MS"
  | "UPSTREAM_MAX_RESPONSE_BYTES"
  | "GATEWAY_PUBLIC_URL"
  | "AUTH_ISSUER"
  | "AUTH_JWKS_URL"
>;

export interface AppDeps {
  /** Signing keys for access tokens; defaults to the issuer's remote JWKS. */
  jwks?: JWTVerifyGetKey;
  /** Clock for the caches (tests). */
  now?: () => number;
}

/** ADR-5: project + tools and consents are cached 30 seconds per instance. */
export const CACHE_TTL_MS = 30_000;

export function createApp(config: AppConfig, store: GatewayStore, deps: AppDeps = {}): Express {
  const now = deps.now ?? Date.now;
  const projects = new TtlCache<GatewayProject | null>({ ttlMs: CACHE_TTL_MS, staleMs: 60_000, now });
  // No stale window: a revoked consent must stop working within the TTL.
  const consents = new TtlCache<GatewayConsent | null>({ ttlMs: CACHE_TTL_MS, now });
  const verifier = createTokenVerifier({
    issuer: config.AUTH_ISSUER,
    jwks: deps.jwks ?? remoteJwks(config.AUTH_JWKS_URL ?? `${config.AUTH_ISSUER.replace(/\/+$/, "")}/jwks`),
  });

  /** D-3 steps 2–5: token, consent, scope. Returns the tools this user allowed. */
  const authorize = async (req: Request, project: GatewayProject): Promise<GatewayToolRow[]> => {
    const token = await verifier.verify(req.get("authorization"), resourceUrl(config.GATEWAY_PUBLIC_URL, project.slug));
    const consent = await consents.get(token.consentId, () => store.loadConsent(token.consentId));
    if (!consent || consent.projectId !== project.id || consent.endUserId !== token.sub || consent.expiresAt <= now()) {
      throw new AuthError(401, "invalid_token", "The access behind this token was revoked or has expired.");
    }
    if (!token.scopes.includes(READ_SCOPE)) throw new AuthError(403, "insufficient_scope", "The token does not allow using tools.");
    const granted = new Set(consent.toolIds);
    // Write tools wait for per-call approval (PR-21); until then only read tools are served.
    return project.tools.filter((t) => granted.has(t.id) && t.access === "read");
  };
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

  // RFC 9728: where clients learn which authorization server to use (D-2 step 3).
  app.get("/.well-known/oauth-protected-resource/mcp/:slug", async (req: Request<{ slug: string }>, res: Response) => {
    const project = await projects.get(req.params.slug, () => store.loadProject(req.params.slug));
    if (!project) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.set("access-control-allow-origin", "*");
    res.set("cache-control", "public, max-age=300");
    res.json({
      resource: resourceUrl(config.GATEWAY_PUBLIC_URL, project.slug),
      authorization_servers: [config.AUTH_ISSUER],
      scopes_supported: [READ_SCOPE],
      bearer_methods_supported: ["header"],
      resource_name: project.name,
    });
  });

  // One remote MCP endpoint per project: https://<gateway>/mcp/<project-slug>
  // Stateless: a fresh server per request serves 2026-07-28 clients natively
  // and 2025-era clients through the SDK's stateless legacy fallback, so the
  // gateway scales horizontally without sticky sessions.
  app.post("/mcp/:slug", async (req: Request<{ slug: string }>, res: Response) => {
    try {
      const slug = req.params.slug;
      const project = await projects.get(slug, () => store.loadProject(slug));
      if (!project) return jsonRpcError(res, 404, -32001, "Unknown project");

      let allowed: GatewayToolRow[];
      try {
        allowed = await authorize(req, project);
      } catch (e) {
        if (!(e instanceof AuthError)) throw e;
        res.set("www-authenticate", wwwAuthenticate(config.GATEWAY_PUBLIC_URL, project.slug, e));
        return jsonRpcError(res, e.status, -32001, e.message);
      }

      const handler = createMcpHandler(() => buildMcpServer(project, allowed, upstream), {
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
