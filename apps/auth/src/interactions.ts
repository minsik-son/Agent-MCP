/**
 * Login and consent screens (oidc-provider "interactions").
 *
 * PR-08 ships only a development login stub and a minimal consent page so the
 * authorization code flow can run end to end. PR-09 adds the signed handoff
 * from the business's own login, PR-19 OIDC federation, and PR-10 the real
 * consent screen with per-tool choices.
 */
import express, { type Request, type Response, type Router } from "express";
import type Provider from "oidc-provider";
import type { SafeFetcher } from "@agent-gate/core/net";
import type { Envelope } from "./crypto/envelope.ts";
import { IdentityError } from "./identity/connector.ts";
import { interactionForToken, startHandoff, verifyHandoff } from "./identity/handoff.ts";
import { escapeHtml, page, slugFromResource } from "./provider.ts";
import type { AuthProject, AuthStore } from "./store.ts";

/** External subject used by the development login stub. */
export const DEV_SUBJECT = "dev-user";

interface InteractionOptions {
  devLoginStub: boolean;
  gatewayPublicUrl: string;
  issuer: string;
  envelope: Envelope;
  fetcher: SafeFetcher;
}

const failPage = (res: Response, status: number, message: string) =>
  res.status(status).type("html").send(page("Sign-in failed", `<h1>Sign-in failed</h1><p>${escapeHtml(message)}</p><p class="muted">Go back to your AI assistant and try connecting again.</p>`));

export function interactionRoutes(provider: Provider, store: AuthStore, opts: InteractionOptions): Router {
  const projectFor = async (resource: unknown): Promise<AuthProject | null> => {
    const slug = slugFromResource(String(resource ?? ""), opts.gatewayPublicUrl);
    return slug ? store.findProject(slug) : null;
  };
  const router = express.Router();
  const form = express.urlencoded({ extended: false, limit: "10kb" });
  router.use((_req, res, next) => {
    res.set("cache-control", "no-store");
    res.set("x-frame-options", "DENY");
    res.set("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
    next();
  });

  router.get("/interaction/:uid", async (req: Request, res: Response) => {
    const details = await provider.interactionDetails(req, res);
    const uid = escapeHtml(details.uid);
    const client = await provider.Client.find(String(details.params.client_id));
    const clientName = escapeHtml(client?.clientName ?? String(details.params.client_id));

    if (details.prompt.name === "login") {
      const project = await projectFor(details.params.resource);
      if (!project) {
        failPage(res, 404, "This service is not available.");
        return;
      }
      const connector = await store.getConnector(project.id);
      if (connector?.kind === "signed_handoff") {
        // ADR-1 step 1: send the browser to the business's own login.
        res.redirect(303, await startHandoff(store.payloads, connector, { uid: details.uid, projectId: project.id }));
        return;
      }
      if (!opts.devLoginStub) {
        res.status(503).type("html").send(page("Sign-in unavailable", "<h1>Sign-in is not set up yet</h1><p>This business has not connected its sign-in to Agent Gate yet.</p>"));
        return;
      }
      res.type("html").send(
        page(
          "Sign in",
          `<h1>Sign in</h1><p><strong>${clientName}</strong> wants to connect to your account.</p>
<p class="muted">Development sign-in: no password is checked.</p>
<form method="post" action="/interaction/${uid}/login"><button class="primary" type="submit">Continue as test user</button></form>`,
        ),
      );
      return;
    }

    const project = await projectFor(details.params.resource);
    res.type("html").send(
      page(
        "Allow access",
        `<h1>Allow access?</h1><p><strong>${clientName}</strong> wants to use <strong>${escapeHtml(project?.name ?? "this service")}</strong> on your behalf.</p>
<form method="post" action="/interaction/${uid}/confirm"><button class="primary" type="submit">Allow</button></form>
<form method="post" action="/interaction/${uid}/abort" style="margin-top:.5rem"><button type="submit">Deny</button></form>`,
      ),
    );
  });

  router.post("/interaction/:uid/login", form, async (req: Request, res: Response) => {
    const details = await provider.interactionDetails(req, res);
    if (!opts.devLoginStub || details.prompt.name !== "login") {
      res.status(400).type("html").send(page("Not allowed", "<h1>Not allowed</h1>"));
      return;
    }
    const project = await projectFor(details.params.resource);
    if (!project) {
      failPage(res, 404, "This service is not available.");
      return;
    }
    const accountId = await store.upsertEndUser(project.id, DEV_SUBJECT);
    await provider.interactionFinished(req, res, { login: { accountId } }, { mergeWithLastSubmission: false });
  });

  // ADR-1 step 2: the business redirects here with its signed token. The
  // interaction cookie is scoped to /interaction/<uid>, so first find the uid
  // (without trusting the token) and bounce the browser there.
  router.get("/handoff/callback", async (req: Request, res: Response) => {
    const token = typeof req.query.token === "string" ? req.query.token : "";
    const uid = token.length < 8_000 ? await interactionForToken(store.payloads, token) : null;
    if (!uid) {
      failPage(res, 400, "This sign-in link is not valid or has expired.");
      return;
    }
    res.redirect(303, `/interaction/${encodeURIComponent(uid)}/handoff?token=${encodeURIComponent(token)}`);
  });

  // ADR-1 steps 4–5: verify, create the end user, continue to consent.
  router.get("/interaction/:uid/handoff", async (req: Request, res: Response) => {
    let details: Awaited<ReturnType<Provider["interactionDetails"]>>;
    try {
      // Throws unless this browser holds the interaction cookie for :uid.
      details = await provider.interactionDetails(req, res);
    } catch {
      failPage(res, 400, "This sign-in must finish in the same browser where it started.");
      return;
    }
    if (details.prompt.name !== "login" || details.uid !== req.params.uid) {
      failPage(res, 400, "This sign-in link is not valid.");
      return;
    }
    const project = await projectFor(details.params.resource);
    const connector = project ? await store.getConnector(project.id) : null;
    if (!project || connector?.kind !== "signed_handoff") {
      failPage(res, 400, "Sign-in is not set up for this service.");
      return;
    }
    try {
      const sub = await verifyHandoff({
        token: typeof req.query.token === "string" ? req.query.token : "",
        issuer: opts.issuer,
        project,
        connector,
        interactionUid: details.uid,
        payloads: store.payloads,
        fetcher: opts.fetcher,
        loadSecret: async () => {
          const sealed = await store.getSecret(project.id, "handoff_hs256");
          return sealed ? opts.envelope.open(sealed, { projectId: project.id, kind: "handoff_hs256", name: "" }) : null;
        },
      });
      const accountId = await store.upsertEndUser(project.id, sub);
      await provider.interactionFinished(req, res, { login: { accountId } }, { mergeWithLastSubmission: false });
    } catch (e) {
      if (e instanceof IdentityError) {
        console.warn("[auth] handoff rejected", { project: project.slug, code: e.code });
        failPage(res, 400, e.message);
        return;
      }
      throw e;
    }
  });

  router.post("/interaction/:uid/confirm", form, async (req: Request, res: Response) => {
    const details = await provider.interactionDetails(req, res);
    const { prompt, params, session } = details;
    if (prompt.name !== "consent" || !session) {
      res.status(400).type("html").send(page("Not allowed", "<h1>Not allowed</h1>"));
      return;
    }
    const grant = details.grantId
      ? await provider.Grant.find(details.grantId)
      : new provider.Grant({ accountId: session.accountId, clientId: String(params.client_id) });
    if (!grant) throw new Error("grant not found");

    // TODO(PR-10): record the consent and the tools the user picked.
    const missing = (prompt.details.missingResourceScopes ?? {}) as Record<string, string[]>;
    for (const [indicator, scopes] of Object.entries(missing)) grant.addResourceScope(indicator, scopes.join(" "));
    const missingOidc = prompt.details.missingOIDCScope as string[] | undefined;
    if (missingOidc?.length) grant.addOIDCScope(missingOidc.join(" "));
    const grantId = await grant.save();
    await provider.interactionFinished(req, res, { consent: { grantId } }, { mergeWithLastSubmission: true });
  });

  router.post("/interaction/:uid/abort", form, async (req: Request, res: Response) => {
    await provider.interactionFinished(
      req,
      res,
      { error: "access_denied", error_description: "The user denied access." },
      { mergeWithLastSubmission: false },
    );
  });

  return router;
}
