/**
 * Login and consent screens (oidc-provider "interactions").
 *
 * Login goes to the project's identity connector: the signed handoff from the
 * business's own login (PR-09) or OIDC federation with its hosted provider
 * (PR-19). Without one, a development login stub (never in production).
 * Consent (PR-10, ADR-4) lets the user pick tools and a duration and records
 * the choice in consents / consent_tools / consent_events in one transaction.
 */
import express, { type Request, type Response, type Router } from "express";
import type Provider from "oidc-provider";
import type { SafeFetcher } from "@agent-gate/core/net";
import type { Envelope } from "./crypto/envelope.ts";
import { MESSAGES, pickLocale, type Locale } from "./consent/i18n.ts";
import { durationChoices, POLICY_VERSION, renderConsent, renderConsentError } from "./consent/screen.ts";
import { CONNECTIONS_PREFIX } from "./connections/routes.ts";
import { destroyGrant } from "./connections/revoke.ts";
import { IdentityError } from "./identity/connector.ts";
import { interactionForToken, startHandoff, verifyHandoff } from "./identity/handoff.ts";
import type { OidcConnector, OidcSettings } from "./identity/oidc.ts";
import { escapeHtml, page, slugFromResource } from "./provider.ts";
import { ConsentError, type AuthProject, type AuthStore, type IdentityConnectorRow } from "./store.ts";

/** External subject used by the development login stub. */
export const DEV_SUBJECT = "dev-user";

interface InteractionOptions {
  devLoginStub: boolean;
  gatewayPublicUrl: string;
  issuer: string;
  envelope: Envelope;
  fetcher: SafeFetcher;
  oidc: OidcConnector;
}

const failPage = (res: Response, status: number, message: string) =>
  res.status(status).type("html").send(page("Sign-in failed", `<h1>Sign-in failed</h1><p>${escapeHtml(message)}</p><p class="muted">Go back to your AI assistant and try connecting again.</p>`));

/** Loads a project's OIDC settings with the decrypted client secret. */
export function oidcSettingsLoader(store: AuthStore, envelope: Envelope) {
  return async (projectId: string, connector: IdentityConnectorRow): Promise<OidcSettings> => {
    const sealed = await store.getSecret(projectId, "oidc_client_secret");
    if (!connector.oidcIssuer || !connector.oidcClientId || !sealed) {
      throw new IdentityError("not_configured", "This project's sign-in connection is incomplete.");
    }
    return {
      issuer: connector.oidcIssuer,
      clientId: connector.oidcClientId,
      clientSecret: envelope.open(sealed, { projectId, kind: "oidc_client_secret", name: "" }),
    };
  };
}

export function interactionRoutes(provider: Provider, store: AuthStore, opts: InteractionOptions): Router {
  const projectFor = async (resource: unknown): Promise<AuthProject | null> => {
    const slug = slugFromResource(String(resource ?? ""), opts.gatewayPublicUrl);
    return slug ? store.findProject(slug) : null;
  };
  const oidcSettings = oidcSettingsLoader(store, opts.envelope);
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
      if (connector?.kind === "oidc") {
        // Send the browser to the business's identity provider.
        try {
          const url = await opts.oidc.start(store.payloads, await oidcSettings(project.id, connector), { uid: details.uid, projectId: project.id });
          res.redirect(303, url);
        } catch (e) {
          if (!(e instanceof IdentityError)) throw e;
          console.warn("[auth] oidc start failed", { project: project.slug, code: e.code });
          failPage(res, 503, "This business's sign-in is not reachable right now.");
        }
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

    // Consent (ADR-4).
    const project = await projectFor(details.params.resource);
    if (!project) {
      failPage(res, 404, "This service is not available.");
      return;
    }
    const context = await store.consentContext(project.id);
    const requested = String(details.params.scope ?? "").split(" ");
    // Browsers check form-action on every redirect after the form post, and Allow/Deny
    // end at the client's redirect URI: allow exactly that origin (or app scheme).
    res.set("content-security-policy", consentCsp(String(details.params.redirect_uri ?? "")));
    res.type("html").send(
      renderConsent({
        locale: pickLocale(req.get("accept-language")),
        uid: details.uid,
        clientName: client?.clientName ?? String(details.params.client_id),
        projectName: project.name,
        redirectUri: String(details.params.redirect_uri ?? ""),
        tools: context.tools,
        writeRequested: requested.includes("tools.write"),
        maxConsentDays: context.maxConsentDays,
        connectionsUrl: `/connections?project=${encodeURIComponent(project.slug)}`,
      }),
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
    // A login started from "Your connections" (PR-15) finishes there instead.
    const base = uid.startsWith(CONNECTIONS_PREFIX) ? `/connections/handoff/${encodeURIComponent(uid)}` : `/interaction/${encodeURIComponent(uid)}/handoff`;
    res.redirect(303, `${base}?token=${encodeURIComponent(token)}`);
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

  // OIDC step 2: the provider redirects here (one URL for all projects). Like
  // the handoff callback, find the interaction by state and bounce the
  // browser to /interaction/<uid>/oidc, where its cookie is checked.
  router.get("/oidc/callback", async (req: Request, res: Response) => {
    const query = new URLSearchParams(req.url.split("?")[1] ?? "");
    const uid = await opts.oidc.interactionForState(store.payloads, query.get("state") ?? "");
    if (!uid || req.url.length > 8_000) {
      failPage(res, 400, "This sign-in link is not valid or has expired.");
      return;
    }
    const base = uid.startsWith(CONNECTIONS_PREFIX) ? `/connections/oidc/${encodeURIComponent(uid)}` : `/interaction/${encodeURIComponent(uid)}/oidc`;
    res.redirect(303, `${base}?${query}`);
  });

  // OIDC steps 3–4: exchange the code, check state, nonce and iss, create the end user.
  router.get("/interaction/:uid/oidc", async (req: Request, res: Response) => {
    let details: Awaited<ReturnType<Provider["interactionDetails"]>>;
    try {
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
    if (!project || connector?.kind !== "oidc") {
      failPage(res, 400, "Sign-in is not set up for this service.");
      return;
    }
    try {
      const sub = await opts.oidc.finish({
        payloads: store.payloads,
        settings: await oidcSettings(project.id, connector),
        projectId: project.id,
        interactionUid: details.uid,
        query: new URLSearchParams(req.url.split("?")[1] ?? ""),
      });
      const accountId = await store.upsertEndUser(project.id, sub);
      await provider.interactionFinished(req, res, { login: { accountId } }, { mergeWithLastSubmission: false });
    } catch (e) {
      if (e instanceof IdentityError) {
        console.warn("[auth] oidc sign-in rejected", { project: project.slug, code: e.code });
        failPage(res, 400, e.message);
        return;
      }
      throw e;
    }
  });

  const revokeGrant = (grantId: string) => destroyGrant(provider, store, grantId);

  router.post("/interaction/:uid/confirm", form, async (req: Request, res: Response) => {
    const details = await provider.interactionDetails(req, res);
    const { prompt, params, session } = details;
    if (prompt.name !== "consent" || !session) {
      res.status(400).type("html").send(page("Not allowed", "<h1>Not allowed</h1>"));
      return;
    }
    const locale: Locale = req.body?.locale === "fr" || req.body?.locale === "en" ? req.body.locale : pickLocale(req.get("accept-language"));
    const m = MESSAGES[locale];
    const reject = (message: string) => res.status(400).type("html").send(renderConsentError(locale, message));

    const project = await projectFor(params.resource);
    if (!project) {
      failPage(res, 404, "This service is not available.");
      return;
    }
    const context = await store.consentContext(project.id);
    const raw: unknown = req.body?.tool;
    const toolIds = [...new Set((Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]).map(String))];
    const days = Number(req.body?.days);
    const chosen = context.tools.filter((t) => toolIds.includes(t.id));
    const requested = String(params.scope ?? "").split(" ");
    const hasWrite = chosen.some((t) => t.access === "write");
    if (!toolIds.length || chosen.length !== toolIds.length || (hasWrite && !requested.includes("tools.write"))) {
      reject(m.errorNoTools);
      return;
    }
    if (!durationChoices(context.maxConsentDays).includes(days)) {
      reject(m.errorDuration);
      return;
    }

    const clientId = String(params.client_id);
    const client = await provider.Client.find(clientId);
    await store.recordClient({
      clientId,
      kind: clientId.startsWith("https://") ? "cimd" : "dcr",
      clientName: client?.clientName ?? null,
      redirectUris: [...(client?.redirectUris ?? [])],
    });

    // The grant lives exactly as long as the consent; refresh tokens end with it.
    // `expiresIn` is accepted by oidc-provider's BaseToken constructor but missing from its types.
    const grantInit = { accountId: session.accountId, clientId, expiresIn: days * 24 * 60 * 60 };
    const grant = new provider.Grant(grantInit as ConstructorParameters<typeof provider.Grant>[0]);
    grant.addResourceScope(String(params.resource), hasWrite ? "tools.read tools.write" : "tools.read");
    // Declining every write tool declines tools.write; mark it so the user is not asked again.
    if (!hasWrite && requested.includes("tools.write")) grant.rejectResourceScope(String(params.resource), "tools.write");
    const missingOidc = prompt.details.missingOIDCScope as string[] | undefined;
    if (missingOidc?.length) grant.addOIDCScope(missingOidc.join(" "));
    const grantId = await grant.save();

    let superseded: string[];
    try {
      ({ supersededGrantIds: superseded } = await store.grantConsent({
        projectId: project.id,
        endUserId: session.accountId,
        clientId,
        oidcGrantId: grantId,
        requestedScopes: requested,
        toolIds,
        days,
        policyVersion: POLICY_VERSION,
        locale,
      }));
    } catch (e) {
      await grant.destroy();
      if (e instanceof ConsentError) {
        console.warn("[auth] consent refused", { project: project.slug, code: e.code });
        reject(e.code === "consent_days_exceeded" ? m.errorDuration : m.errorNoTools);
        return;
      }
      throw e;
    }
    // One active consent per user and client: the replaced one stops working now.
    for (const old of superseded) await revokeGrant(old);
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

const UNSAFE_SCHEMES = new Set(["javascript:", "data:", "blob:", "file:", "filesystem:"]);

/** The consent page's CSP: like the others, plus the client's redirect target for form-action. */
export function consentCsp(redirectUri: string): string {
  let target = "";
  try {
    const url = new URL(redirectUri);
    if (url.protocol === "https:" || url.protocol === "http:") target = ` ${url.origin}`;
    else if (/^[a-z][a-z0-9+.-]*:$/.test(url.protocol) && !UNSAFE_SCHEMES.has(url.protocol)) target = ` ${url.protocol}`;
  } catch {
    // No usable redirect URI: oidc-provider will refuse the request anyway.
  }
  return `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'${target}; frame-ancestors 'none'`;
}
