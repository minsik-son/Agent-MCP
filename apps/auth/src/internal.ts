/**
 * Internal API for the console (ADR-2: the console never holds the KEK).
 *
 * The console calls these routes server-to-server with the signed-in user's
 * Supabase access token. We verify the token with Supabase and check the user
 * belongs to the project's organization ourselves, because this app uses the
 * service role key, which bypasses RLS.
 */
import { randomBytes } from "node:crypto";
import { isForbiddenHeader } from "@agent-gate/core";
import express, { type NextFunction, type Request, type Response, type Router } from "express";
import { z } from "zod";
import type { Envelope } from "./crypto/envelope.ts";
import { IdentityError } from "./identity/connector.ts";
import type { OidcConnector } from "./identity/oidc.ts";
import type { Revoker } from "./connections/revoke.ts";
import type { AuthStore } from "./store.ts";

interface InternalOptions {
  envelope: Envelope;
  /** Plain http connect URLs only outside production. */
  allowHttp: boolean;
  /** Checks an OIDC issuer's discovery document before it is saved. */
  oidc: OidcConnector;
  /** D-4: revokes a consent and its tokens. */
  revoke: Revoker;
}

const uuid = z.uuid();

export function internalRoutes(store: AuthStore, opts: InternalOptions): Router {
  const router = express.Router();
  router.use("/internal", express.json({ limit: "10kb" }), (_req, res, next) => {
    res.set("cache-control", "no-store");
    next();
  });

  const authorize = async (req: Request, res: Response, next: NextFunction) => {
    const header = req.get("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    const userId = token ? await store.consoleUser(token) : null;
    if (!userId) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    const projectId = String(req.params.projectId);
    if (!uuid.safeParse(projectId).success || !(await store.isProjectMember(userId, projectId))) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.locals.userId = userId;
    res.locals.projectId = projectId;
    next();
  };

  const url = (https: boolean) =>
    z.url({ protocol: https ? /^https$/ : /^https?$/ }).max(2000);
  const handoffBody = z
    .object({
      kind: z.literal("signed_handoff"),
      connect_url: url(!opts.allowHttp),
      handoff_alg: z.enum(["HS256", "ES256"]),
      handoff_jwks_url: url(true).optional(),
    })
    .refine((b) => b.handoff_alg !== "ES256" || !!b.handoff_jwks_url, { message: "ES256 needs a JWKS URL.", path: ["handoff_jwks_url"] });
  const oidcBody = z.object({
    kind: z.literal("oidc"),
    oidc_issuer: url(!opts.allowHttp),
    oidc_client_id: z.string().trim().min(1).max(255),
    // Write-only: never returned. Omit to keep the stored one.
    oidc_client_secret: z.string().min(1).max(2000).optional(),
  });
  const connectorBody = z.union([handoffBody, oidcBody]);

  router.put("/internal/projects/:projectId/identity-connector", authorize, async (req, res) => {
    const parsed = connectorBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_request", message: parsed.error.issues[0]?.message });
      return;
    }
    const b = parsed.data;
    const projectId = res.locals.projectId as string;
    const userId = res.locals.userId as string;

    if (b.kind === "signed_handoff") {
      await store.saveConnector({
        projectId,
        kind: b.kind,
        connectUrl: b.connect_url,
        handoffAlg: b.handoff_alg,
        handoffJwksUrl: b.handoff_alg === "ES256" ? b.handoff_jwks_url! : null,
        oidcIssuer: null,
        oidcClientId: null,
      });
      await store.recordAdminEvent(projectId, userId, "identity.updated", { kind: b.kind, alg: b.handoff_alg });
      res.json({ ok: true });
      return;
    }

    // OIDC: the issuer must publish a usable discovery document, and a client secret must exist.
    // Kept exactly as typed: it must equal the provider's `issuer` (Auth0's ends with "/").
    const issuer = b.oidc_issuer;
    try {
      await opts.oidc.discover(issuer);
    } catch (e) {
      const message = e instanceof IdentityError ? e.message : "Could not read the provider's OpenID configuration.";
      res.status(400).json({ error: "invalid_issuer", message });
      return;
    }
    if (!b.oidc_client_secret && !(await store.getSecret(projectId, "oidc_client_secret"))) {
      res.status(400).json({ error: "invalid_request", message: "Enter the client secret from your provider." });
      return;
    }
    if (b.oidc_client_secret) {
      const sealed = opts.envelope.seal(b.oidc_client_secret, { projectId, kind: "oidc_client_secret", name: "" });
      await store.putSecret(projectId, "oidc_client_secret", "", sealed, userId);
      await store.recordAdminEvent(projectId, userId, "secret.created", { kind: "oidc_client_secret" });
    }
    await store.saveConnector({
      projectId,
      kind: "oidc",
      connectUrl: null,
      handoffAlg: null,
      handoffJwksUrl: null,
      oidcIssuer: issuer,
      oidcClientId: b.oidc_client_id,
    });
    await store.recordAdminEvent(projectId, userId, "identity.updated", { kind: "oidc", issuer });
    res.json({ ok: true });
  });

  // ADR-2: how the gateway proves the user to the business's API, and an
  // optional static header (e.g. X-Api-Key) for assertion_header mode. The
  // value is write-only: stored sealed, never returned.
  const headerName = z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "Use letters, digits and dashes only.")
    .refine((n) => n === "authorization" || !isForbiddenHeader(n), "Agent Gate sets this header itself.");
  const upstreamAuthBody = z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("assertion_bearer") }),
    z.object({
      mode: z.literal("assertion_header"),
      header_name: headerName.optional(),
      header_value: z.string().min(1).max(4000).optional(),
      remove_header: z.boolean().optional(),
    }),
  ]);

  router.put("/internal/projects/:projectId/upstream-auth", authorize, async (req, res) => {
    const parsed = upstreamAuthBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_request", message: parsed.error.issues[0]?.message });
      return;
    }
    const b = parsed.data;
    const projectId = res.locals.projectId as string;
    const userId = res.locals.userId as string;
    if (b.mode === "assertion_header") {
      if (b.header_value && !b.header_name) {
        res.status(400).json({ error: "invalid_request", message: "Enter the header name." });
        return;
      }
      if (b.remove_header) {
        await store.deleteSecrets(projectId, "upstream_header");
      } else if (b.header_name && b.header_value) {
        const sealed = opts.envelope.seal(b.header_value, { projectId, kind: "upstream_header", name: b.header_name });
        await store.putSecret(projectId, "upstream_header", b.header_name, sealed, userId);
        // One static header per project for now: replacing it removes the old one.
        await store.deleteSecrets(projectId, "upstream_header", b.header_name);
        await store.recordAdminEvent(projectId, userId, "secret.created", { kind: "upstream_header", name: b.header_name });
      }
    }
    await store.setUpstreamAuthMode(projectId, b.mode);
    await store.recordAdminEvent(projectId, userId, "upstream_auth.updated", { mode: b.mode });
    res.json({ ok: true });
  });

  // Returns the new secret exactly once; only its ciphertext is stored.
  router.post("/internal/projects/:projectId/handoff-secret", authorize, async (_req, res) => {
    const projectId = res.locals.projectId as string;
    const secret = randomBytes(32).toString("base64url");
    const sealed = opts.envelope.seal(secret, { projectId, kind: "handoff_hs256", name: "" });
    await store.putSecret(projectId, "handoff_hs256", "", sealed, res.locals.userId as string);
    await store.recordAdminEvent(projectId, res.locals.userId as string, "secret.created", { kind: "handoff_hs256" });
    res.status(201).json({ secret });
  });

  // D-4 entry point 2: the business revokes a consent from the console.
  router.delete("/internal/projects/:projectId/consents/:consentId", authorize, async (req, res) => {
    const consentId = String(req.params.consentId);
    if (!uuid.safeParse(consentId).success) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const projectId = res.locals.projectId as string;
    const done = await opts.revoke(projectId, consentId, "business");
    if (!done) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    await store.recordAdminEvent(projectId, res.locals.userId as string, "consent.revoked", { consent_id: consentId });
    res.status(204).end();
  });

  return router;
}
