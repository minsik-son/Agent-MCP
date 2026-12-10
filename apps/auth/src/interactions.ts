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
import { escapeHtml, page, slugFromResource } from "./provider.ts";
import type { AuthStore } from "./store.ts";

export const DEV_ACCOUNT_ID = "dev-user";

interface InteractionOptions {
  devLoginStub: boolean;
  gatewayPublicUrl: string;
}

export function interactionRoutes(provider: Provider, store: AuthStore, opts: InteractionOptions): Router {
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

    const resource = String(details.params.resource ?? "");
    const slug = slugFromResource(resource, opts.gatewayPublicUrl);
    const project = slug ? await store.findProject(slug) : null;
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
    await provider.interactionFinished(req, res, { login: { accountId: DEV_ACCOUNT_ID } }, { mergeWithLastSubmission: false });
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
