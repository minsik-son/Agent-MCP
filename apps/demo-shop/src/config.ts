/**
 * Demo shop settings. This app plays the part of an Agent Gate customer (a small
 * online store) so the whole flow can be shown end to end (PR-16).
 */
export interface DemoConfig {
  NODE_ENV: string;
  PORT: number;
  HOST: string;
  /** Where this shop is reachable. The API lives at `${PUBLIC_URL}/api`; its origin is the assertion audience. */
  PUBLIC_URL: string;
  /** The project's slug in Agent Gate: the `iss` of handoff tokens. */
  PROJECT_SLUG: string;
  /** Agent Gate's authorization server (apps/auth): handoff tokens go to `${AUTH_ISSUER}/handoff/callback`. */
  AUTH_ISSUER: string;
  /** The gateway: the `iss` of user assertions. Its keys are at `${GATEWAY_ISSUER}/.well-known/jwks.json`. */
  GATEWAY_ISSUER: string;
  GATEWAY_JWKS_URL: string;
  /** HS256: the handoff secret the console showed once. */
  HANDOFF_SECRET: string | undefined;
  /** ES256 instead: a private JWKS (current key first). Its public half is served at /.well-known/jwks.json. */
  HANDOFF_JWKS: string | undefined;
  /** Optional: require this value in `X-Api-Key` (for the assertion_header mode). */
  API_KEY: string | undefined;
}

const trimSlash = (u: string) => u.replace(/\/+$/, "");

export function loadConfig(env: NodeJS.ProcessEnv = process.env): DemoConfig {
  const port = Number(env.PORT ?? 8790);
  const config: DemoConfig = {
    NODE_ENV: env.NODE_ENV ?? "development",
    PORT: port,
    HOST: env.HOST ?? "127.0.0.1",
    PUBLIC_URL: trimSlash(env.DEMO_PUBLIC_URL ?? `http://localhost:${port}`),
    PROJECT_SLUG: env.DEMO_PROJECT_SLUG ?? "demo-shop",
    AUTH_ISSUER: trimSlash(env.AUTH_ISSUER ?? "http://localhost:8788"),
    GATEWAY_ISSUER: trimSlash(env.GATEWAY_ISSUER ?? "http://localhost:8787"),
    GATEWAY_JWKS_URL: "",
    HANDOFF_SECRET: env.DEMO_HANDOFF_SECRET || undefined,
    HANDOFF_JWKS: env.DEMO_HANDOFF_JWKS || undefined,
    API_KEY: env.DEMO_API_KEY || undefined,
  };
  config.GATEWAY_JWKS_URL = env.GATEWAY_JWKS_URL ?? `${config.GATEWAY_ISSUER}/.well-known/jwks.json`;
  for (const key of ["PUBLIC_URL", "AUTH_ISSUER", "GATEWAY_ISSUER", "GATEWAY_JWKS_URL"] as const) {
    let url: URL;
    try {
      url = new URL(config[key]);
    } catch {
      throw new Error(`${key} is not a URL.`);
    }
    if (config.NODE_ENV === "production" && url.protocol !== "https:") throw new Error(`${key} must be https in production.`);
  }
  if (!/^[a-z0-9-]{1,63}$/.test(config.PROJECT_SLUG)) throw new Error("DEMO_PROJECT_SLUG is not a valid slug.");
  if (config.HANDOFF_SECRET && config.HANDOFF_JWKS) throw new Error("Set DEMO_HANDOFF_SECRET or DEMO_HANDOFF_JWKS, not both.");
  return config;
}
