import type { Express, Request, Response } from "express";
import { randomUUID } from "node:crypto";
import type { JWTVerifyGetKey } from "jose";
import { isForbiddenHeader } from "@agent-gate/core";
import { envelopeFromEnv, type Envelope } from "@agent-gate/core/crypto";
import { createAssertionSigner, type AssertionSigner } from "./assertion.ts";
import { createMcpExpressApp } from "@modelcontextprotocol/express";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler } from "@modelcontextprotocol/server";
import type { Config } from "./config.ts";
import { buildMcpServer, GATEWAY_VERSION, type Caller } from "./mcp.ts";
import { AuthError, createTokenVerifier, READ_SCOPE, WRITE_SCOPE, remoteJwks, resourceUrl, wwwAuthenticate, type AccessToken } from "./auth.ts";
import { TtlCache } from "./cache.ts";
import { TokenBuckets } from "./rate-limit.ts";
import type { GatewayConsent, GatewayProject, GatewayStore, GatewayToolRow } from "./store.ts";
import { createSafeFetch } from "@agent-gate/core/net";
import type { UpstreamOptions } from "./upstream.ts";
import { AuditQueue } from "./audit.ts";
import { approvedArgs, canonicalJson } from "./approval.ts";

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
  | "ASSERTION_JWKS"
> &
  Partial<Pick<Config, "RATE_LIMIT_CONSENT_PER_MIN" | "RATE_LIMIT_PROJECT_PER_MIN">>;

export interface AppDeps {
  /** Signing keys for access tokens; defaults to the issuer's remote JWKS. */
  jwks?: JWTVerifyGetKey;
  /** Clock for the caches (tests). */
  now?: () => number;
  /** Signs the user assertion; created from ASSERTION_JWKS when omitted. */
  signer?: AssertionSigner;
  /** Opens static upstream headers; created from AG_KEK_V* when omitted. */
  envelope?: Envelope;
  /** Audit writer; defaults to a queue over the store (ADR-13). */
  audit?: AuditQueue;
  /** Replaces the PII masker (tests of the fail-closed path). */
  mask?: UpstreamOptions["mask"];
}

/** Static headers may not override what the gateway controls; Authorization is free in assertion_header mode. */
const staticHeaderAllowed = (name: string) => name === "authorization" || !isForbiddenHeader(name);

/** ADR-5: project + tools and consents are cached 30 seconds per instance. */
export const CACHE_TTL_MS = 30_000;

const trimSlash = (url: string) => url.replace(/\/+$/, "");

export interface GatewayApp extends Express {
  /** Flush on shutdown. */
  audit: AuditQueue;
}

export function createApp(config: AppConfig, store: GatewayStore, deps: AppDeps = {}): GatewayApp {
  const now = deps.now ?? Date.now;
  const audit = deps.audit ?? new AuditQueue({ sink: store });
  const projects = new TtlCache<GatewayProject | null>({ ttlMs: CACHE_TTL_MS, staleMs: 60_000, now });
  // No stale window: a revoked consent must stop working within the TTL.
  const consents = new TtlCache<GatewayConsent | null>({ ttlMs: CACHE_TTL_MS, now });
  const verifier = createTokenVerifier({
    issuer: config.AUTH_ISSUER,
    jwks: deps.jwks ?? remoteJwks(config.AUTH_JWKS_URL ?? `${config.AUTH_ISSUER.replace(/\/+$/, "")}/jwks`),
  });

  const signer = deps.signer ? Promise.resolve(deps.signer) : createAssertionSigner(trimSlash(config.GATEWAY_PUBLIC_URL), config.ASSERTION_JWKS);
  const envelope = deps.envelope ?? envelopeFromEnv(process.env, config.NODE_ENV !== "production");
  // D-3 step 9: decrypted static headers are kept 5 minutes.
  const staticHeaders = new TtlCache<Record<string, string>>({ ttlMs: 5 * 60_000, now });

  const loadStaticHeaders = async (projectId: string) => {
    const out: Record<string, string> = {};
    for (const h of await store.loadUpstreamHeaders(projectId)) {
      if (!staticHeaderAllowed(h.name)) {
        console.warn("[gateway] skipping a static header the gateway controls", { projectId, name: h.name });
        continue;
      }
      out[h.name] = envelope.open(h, { projectId, kind: "upstream_header", name: h.name });
    }
    return out;
  };

  /** D-3 step 9: the signed user assertion, plus static headers in assertion_header mode. */
  const buckets = new TokenBuckets(now);
  const consentLimit = { perMinute: config.RATE_LIMIT_CONSENT_PER_MIN ?? 60 };
  const projectLimit = { perMinute: config.RATE_LIMIT_PROJECT_PER_MIN ?? 600 };

  const callerFor = (project: GatewayProject, token: AccessToken, consent: GatewayConsent): Caller => ({
    subject: consent.externalSubject,
    rateLimit: () =>
      buckets.take([
        { key: `c:${consent.id}`, rule: consentLimit },
        { key: `p:${project.id}`, rule: projectLimit },
      ]),
    audit: (entry) =>
      audit.push({
        ...entry,
        createdAt: new Date(now()).toISOString(),
        projectId: project.id,
        consentId: consent.id,
        endUserId: consent.endUserId,
        clientId: token.clientId,
      }),
    approvals: {
      consume: (tool, hash) => store.consumeApproval(consent.id, tool.id, hash),
      async request(tool, hash, args) {
        const id = randomUUID();
        // Only for the approval page to show; sealed and wiped when the user decides (PR-21).
        const sealedArgs = envelope.seal(canonicalJson(approvedArgs(tool, args)), { projectId: project.id, kind: "approval_args", name: id });
        const pending = await store.requestApproval({ id, projectId: project.id, consentId: consent.id, toolId: tool.id, argsHash: hash, sealedArgs });
        return { id: pending.id, url: `${trimSlash(config.AUTH_ISSUER)}/connections/approve/${pending.id}` };
      },
    },
    async credentials(tool, requestId): Promise<Record<string, string>> {
      const assertion = await (await signer).sign({
        audience: new URL(project.upstreamBaseUrl!).origin,
        subject: consent.externalSubject,
        clientId: token.clientId,
        project: project.slug,
        tool: tool.name,
        consentId: consent.id,
        requestId,
      });
      if (project.upstreamAuthMode === "assertion_header") {
        const statics = await staticHeaders.get(project.id, () => loadStaticHeaders(project.id));
        return { ...statics, "agent-gate-assertion": assertion };
      }
      return { authorization: `Bearer ${assertion}` };
    },
  });

  /** D-3 steps 2–5: token, consent, scope. Returns the tools this user allowed and who is calling. */
  const authorize = async (req: Request, project: GatewayProject): Promise<{ allowed: GatewayToolRow[]; caller: Caller }> => {
    const token = await verifier.verify(req.get("authorization"), resourceUrl(config.GATEWAY_PUBLIC_URL, project.slug));
    const consent = await consents.get(token.consentId, () => store.loadConsent(token.consentId));
    if (!consent || consent.projectId !== project.id || consent.endUserId !== token.sub || consent.expiresAt <= now()) {
      throw new AuthError(401, "invalid_token", "The access behind this token was revoked or has expired.");
    }
    if (!token.scopes.includes(READ_SCOPE)) throw new AuthError(403, "insufficient_scope", "The token does not allow using tools.");
    const granted = new Set(consent.toolIds);
    // Write tools need tools.write on the token and the consent, and then a per-call approval (PR-21).
    const canWrite = token.scopes.includes(WRITE_SCOPE) && consent.scopes.includes(WRITE_SCOPE);
    const allowed = project.tools.filter((t) => granted.has(t.id) && (t.access === "read" || canWrite));
    return { allowed, caller: callerFor(project, token, consent) };
  };
  const upstream: UpstreamOptions = {
    fetcher: createSafeFetch({
      // B-09: plain http only outside production.
      allowHttp: config.NODE_ENV !== "production",
      allowPrivate: config.ALLOW_PRIVATE_UPSTREAMS,
    }),
    timeoutMs: config.UPSTREAM_TIMEOUT_MS,
    maxResponseBytes: config.UPSTREAM_MAX_RESPONSE_BYTES,
    mask: deps.mask,
  };
  const app = createMcpExpressApp({ host: config.HOST, allowedHosts: config.ALLOWED_HOSTS });

  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok", version: GATEWAY_VERSION });
  });

  // ADR-2: businesses verify the user assertion with these keys.
  app.get("/.well-known/jwks.json", async (_req: Request, res: Response) => {
    res.set("cache-control", "public, max-age=300");
    res.set("access-control-allow-origin", "*");
    res.json((await signer).publicJwks);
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
      scopes_supported: [READ_SCOPE, WRITE_SCOPE],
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
      // ADR-13: no call may run that cannot be audited.
      if (audit.full) {
        res.set("retry-after", "5");
        return jsonRpcError(res, 503, -32000, "The gateway is busy. Try again in a few seconds.");
      }

      let allowed: GatewayToolRow[];
      let caller: Caller;
      try {
        ({ allowed, caller } = await authorize(req, project));
      } catch (e) {
        if (!(e instanceof AuthError)) throw e;
        res.set("www-authenticate", wwwAuthenticate(config.GATEWAY_PUBLIC_URL, project.slug, e));
        return jsonRpcError(res, e.status, -32001, e.message);
      }

      const handler = createMcpHandler(() => buildMcpServer(project, allowed, upstream, caller), {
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

  return Object.assign(app, { audit });
}
