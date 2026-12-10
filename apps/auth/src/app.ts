import express, { type ErrorRequestHandler, type Express } from "express";
import type Provider from "oidc-provider";
import { createSafeFetch } from "@agent-gate/core/net";
import type { Config } from "./config.ts";
import type { Envelope } from "./crypto/envelope.ts";
import { OidcConnector } from "./identity/oidc.ts";
import { connectionsRoutes } from "./connections/routes.ts";
import { createRevoker } from "./connections/revoke.ts";
import { interactionRoutes, oidcSettingsLoader } from "./interactions.ts";
import { internalRoutes } from "./internal.ts";
import { createProvider } from "./provider.ts";
import { perIpLimit } from "./rate-limit.ts";
import type { AuthStore } from "./store.ts";

export type AppConfig = Pick<
  Config,
  | "NODE_ENV"
  | "AUTH_ISSUER"
  | "GATEWAY_PUBLIC_URL"
  | "AUTH_JWKS"
  | "AUTH_COOKIE_KEYS"
  | "DEV_LOGIN_STUB"
  | "ALLOW_PRIVATE_FETCH"
  | "DCR_PER_IP_PER_HOUR"
>;

export function createApp(config: AppConfig, store: AuthStore, envelope: Envelope): { app: Express; provider: Provider } {
  const provider = createProvider(config, store);
  // Business JWKS and identity providers are fetched like any other outside URL (PR-03).
  // ALLOW_PRIVATE_FETCH (refused in production) also allows plain http for local test IdPs.
  const fetcher = createSafeFetch({ allowHttp: config.ALLOW_PRIVATE_FETCH, allowPrivate: config.ALLOW_PRIVATE_FETCH });
  const oidc = new OidcConnector({
    fetcher,
    redirectUri: `${config.AUTH_ISSUER}/oidc/callback`,
    allowInsecure: config.ALLOW_PRIVATE_FETCH,
  });
  const app = express();
  app.disable("x-powered-by");
  if (config.NODE_ENV === "production") app.set("trust proxy", 1);

  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok" });
  });

  // RFC 8414 metadata: the same document oidc-provider serves for OpenID discovery.
  app.get("/.well-known/oauth-authorization-server", (req, _res, next) => {
    req.url = "/.well-known/openid-configuration";
    next();
  });

  app.post("/reg", perIpLimit(config.DCR_PER_IP_PER_HOUR, 60 * 60 * 1000));

  const revoke = createRevoker(provider, store);
  // D-4 entry point 3: a client revoking its refresh token at /token/revocation
  // ends the grant; end the consent with it. Other grant revocations by
  // oidc-provider (refresh token reuse) are recorded as "system".
  provider.on("grant.revoked", (ctx: { oidc?: { route?: string } }, grantId: string) => {
    const actor = ctx?.oidc?.route === "revocation" ? "client" : "system";
    store.revokeConsentByGrant(grantId, actor).catch((e: unknown) => {
      console.error("[auth] could not record a grant revocation", { code: (e as { code?: string }).code ?? (e as Error).name });
    });
  });

  app.use(internalRoutes(store, { envelope, allowHttp: config.NODE_ENV !== "production", oidc, revoke }));
  app.use(
    connectionsRoutes(store, {
      issuer: config.AUTH_ISSUER,
      envelope,
      fetcher,
      oidc,
      devLoginStub: config.DEV_LOGIN_STUB,
      revoke,
      oidcSettings: oidcSettingsLoader(store, envelope),
    }),
  );
  app.use(
    interactionRoutes(provider, store, {
      devLoginStub: config.DEV_LOGIN_STUB,
      gatewayPublicUrl: config.GATEWAY_PUBLIC_URL,
      issuer: config.AUTH_ISSUER,
      envelope,
      fetcher,
      oidc,
    }),
  );
  app.use(provider.callback());

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    console.error("[auth] request failed", err);
    if (!res.headersSent) res.status(500).type("text").send("Something went wrong.");
  };
  app.use(onError);

  return { app, provider };
}
