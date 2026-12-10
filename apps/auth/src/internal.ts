/**
 * Internal API for the console (ADR-2: the console never holds the KEK).
 *
 * The console calls these routes server-to-server with the signed-in user's
 * Supabase access token. We verify the token with Supabase and check the user
 * belongs to the project's organization ourselves, because this app uses the
 * service role key, which bypasses RLS.
 */
import { randomBytes } from "node:crypto";
import express, { type NextFunction, type Request, type Response, type Router } from "express";
import { z } from "zod";
import type { Envelope } from "./crypto/envelope.ts";
import type { AuthStore } from "./store.ts";

interface InternalOptions {
  envelope: Envelope;
  /** Plain http connect URLs only outside production. */
  allowHttp: boolean;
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

  router.put("/internal/projects/:projectId/identity-connector", authorize, async (req, res) => {
    const parsed = handoffBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_request", message: parsed.error.issues[0]?.message });
      return;
    }
    const b = parsed.data;
    const projectId = res.locals.projectId as string;
    await store.saveConnector({
      projectId,
      kind: b.kind,
      connectUrl: b.connect_url,
      handoffAlg: b.handoff_alg,
      handoffJwksUrl: b.handoff_alg === "ES256" ? b.handoff_jwks_url! : null,
    });
    await store.recordAdminEvent(projectId, res.locals.userId as string, "identity.updated", { kind: b.kind, alg: b.handoff_alg });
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

  return router;
}
