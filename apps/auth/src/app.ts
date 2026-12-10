import express, { type Express } from "express";
import type Provider from "oidc-provider";
import type { Config } from "./config.ts";
import { interactionRoutes } from "./interactions.ts";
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

export function createApp(config: AppConfig, store: AuthStore): { app: Express; provider: Provider } {
  const provider = createProvider(config, store);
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

  app.use(interactionRoutes(provider, store, { devLoginStub: config.DEV_LOGIN_STUB, gatewayPublicUrl: config.GATEWAY_PUBLIC_URL }));
  app.use(provider.callback());

  return { app, provider };
}
