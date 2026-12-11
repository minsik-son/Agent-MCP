/**
 * The OAuth 2.1 authorization server engine (ADR-3): oidc-provider with one
 * issuer per region. Projects are told apart by the RFC 8707 `resource`
 * parameter, which must be the project's MCP URL exactly.
 */
import { generateKeyPairSync, randomUUID } from "node:crypto";
import Provider, { errors, type Configuration, type JWK, type KoaContextWithOIDC } from "oidc-provider";
import { createSafeFetch } from "@agent-gate/core/net";
import { createAdapterClass } from "./adapter.ts";
import type { Config } from "./config.ts";
import type { AuthStore } from "./store.ts";

export const SCOPES = ["tools.read", "tools.write"] as const;
export const ACCESS_TOKEN_TTL = 15 * 60;
/** Fallback only: grants are created with the consent's duration (PR-10). */
export const GRANT_TTL = 30 * 24 * 60 * 60;

export type ProviderConfig = Pick<
  Config,
  "NODE_ENV" | "AUTH_ISSUER" | "GATEWAY_PUBLIC_URL" | "AUTH_JWKS" | "AUTH_COOKIE_KEYS" | "ALLOW_PRIVATE_FETCH"
>;

/** Development keys only; production must pass AUTH_JWKS (enforced by config). */
function ephemeralJwks(): { keys: JWK[] } {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return { keys: [{ ...(privateKey.export({ format: "jwk" }) as JWK), kid: randomUUID(), alg: "ES256", use: "sig" }] };
}

/** `${GATEWAY_PUBLIC_URL}/mcp/<slug>` → slug, or null when the URL is anything else. */
export function slugFromResource(resource: string, gatewayPublicUrl: string): string | null {
  const prefix = `${gatewayPublicUrl.replace(/\/$/, "")}/mcp/`;
  if (!resource.startsWith(prefix)) return null;
  const slug = resource.slice(prefix.length);
  return /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])?$/.test(slug) ? slug : null;
}

export function createProvider(config: ProviderConfig, store: AuthStore): Provider {
  const cookieKeys = config.AUTH_COOKIE_KEYS ?? ["dev-only-cookie-key-change-me"];
  const jwks = config.AUTH_JWKS ? (JSON.parse(config.AUTH_JWKS) as { keys: JWK[] }) : ephemeralJwks();
  const issuerHost = new URL(config.AUTH_ISSUER).host;
  const gatewayHost = new URL(config.GATEWAY_PUBLIC_URL).host;

  // ADR-3: CIMD documents are fetched with the SSRF-safe fetch from PR-03.
  const safe = createSafeFetch({ allowHttp: false, allowPrivate: config.ALLOW_PRIVATE_FETCH });

  const configuration: Configuration = {
    adapter: createAdapterClass(store.payloads, cookieKeys[0]!),
    jwks,
    cookies: { keys: cookieKeys },
    // tools.* are resource-server scopes (from getResourceServerInfo), not OpenID scopes.
    scopes: ["openid"],
    discovery: { scopes_supported: [...SCOPES] },
    responseTypes: ["code"],
    clientDefaults: {
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      id_token_signed_response_alg: "ES256", // our only signing key type
    },
    pkce: { required: () => true }, // S256 is the only method oidc-provider 9 accepts.
    features: {
      devInteractions: { enabled: false },
      userinfo: { enabled: false },
      revocation: { enabled: true },
      registration: { enabled: true, initialAccessToken: false },
      clientIdMetadataDocument: {
        enabled: true,
        ack: "draft-03",
        // Never treat our own hosts as client identities.
        allowFetch: (_ctx, clientId) => {
          const host = new URL(clientId).host;
          return host !== issuerHost && host !== gatewayHost;
        },
      },
      resourceIndicators: {
        enabled: true,
        // No resource, no project: refuse instead of issuing an unscoped token.
        defaultResource: (_ctx, _client, oneOf) => {
          if (oneOf?.length) return oneOf;
          throw new errors.InvalidTarget("the resource parameter is required");
        },
        useGrantedResource: () => true,
        getResourceServerInfo: async (_ctx, resource) => {
          const slug = slugFromResource(resource, config.GATEWAY_PUBLIC_URL);
          const project = slug ? await store.findProject(slug) : null;
          if (!project) throw new errors.InvalidTarget("unknown resource");
          return {
            scope: SCOPES.join(" "),
            audience: resource, // the MCP URL exactly; the gateway checks it in PR-11
            accessTokenTTL: ACCESS_TOKEN_TTL,
            accessTokenFormat: "jwt",
            jwt: { sign: { alg: "ES256" } },
          };
        },
      },
    },
    ttl: {
      AccessToken: ACCESS_TOKEN_TTL,
      AuthorizationCode: 60,
      Interaction: 10 * 60,
      Session: 24 * 60 * 60,
      Grant: GRANT_TTL,
      // Ends with the grant, which ends with the consent.
      RefreshToken: (ctx: KoaContextWithOIDC) => {
        const grant = ctx.oidc.entities.Grant;
        const left = grant?.exp ? grant.exp - Math.floor(Date.now() / 1000) : GRANT_TTL;
        return Math.max(60, left);
      },
    },
    // Issue a refresh token whenever the client registered the grant type (ADR-3).
    issueRefreshToken: (_ctx, client) => client.grantTypeAllowed("refresh_token"),
    rotateRefreshToken: true,
    // Tokens outlive the browser session at the authorization server; they end with the grant.
    expiresWithSession: () => false,
    // accountId is end_users.id, set by the identity connector at login.
    findAccount: (_ctx, sub) => ({ accountId: sub, claims: () => ({ sub }) }),
    // ADR-4: access tokens name the consent; the gateway checks it on every call (PR-11).
    // No active consent (revoked, expired, superseded) means no new access token.
    extraTokenClaims: async (_ctx, token) => {
      if (token.kind !== "AccessToken" || !token.grantId) return undefined;
      const consent = await store.activeConsentForGrant(token.grantId);
      if (!consent) throw new errors.InvalidGrant("the consent is no longer active");
      return { consent_id: consent.consentId };
    },
    interactions: { url: (_ctx, interaction) => `/interaction/${interaction.uid}` },
    fetch: (url, options) => {
      // CIMD fetches are plain GETs; drop oidc-provider's own dispatcher and use ours.
      const init = options as { method?: string; headers?: Record<string, string> | Headers };
      return safe.fetch(String(url), {
        method: init.method ?? "GET",
        headers: init.headers instanceof Headers ? Object.fromEntries(init.headers) : init.headers,
        signal: AbortSignal.timeout(5_000),
      }) as unknown as Promise<Response>;
    },
    renderError: (ctx, out) => {
      ctx.type = "html";
      ctx.body = errorPage(String(out.error ?? "server_error"), String(out.error_description ?? ""));
    },
  };

  const provider = new Provider(config.AUTH_ISSUER, configuration);
  if (config.NODE_ENV === "production") provider.proxy = true;

  provider.on("registration_create.success", (_ctx, client) => {
    store
      .recordClient({ clientId: client.clientId, kind: "dcr", clientName: client.clientName ?? null, redirectUris: [...(client.redirectUris ?? [])] })
      .catch((e: unknown) => console.error("[auth] could not record client", e));
  });
  provider.on("grant.success", (ctx: KoaContextWithOIDC) => {
    const client = ctx.oidc.client;
    if (!client || !client.clientId.startsWith("https://")) return;
    store
      .recordClient({ clientId: client.clientId, kind: "cimd", clientName: client.clientName ?? null, redirectUris: [...(client.redirectUris ?? [])] })
      .catch((e: unknown) => console.error("[auth] could not record client", e));
  });

  return provider;
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * Shell for every page an end user sees (consent, approval, connections, errors).
 * Light and plain on purpose: these are the business's customers, not developers.
 * System fonts only, so no third party learns who opened the page.
 */
const PAGE_CSS = [
  ":root{color-scheme:light;--fg:#171717;--muted:#525252;--line:#e5e5e5;--bg:#fafafa;--accent:#4f74ff}",
  "*{box-sizing:border-box}",
  "body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;padding:4rem 1rem 2rem;background:var(--bg);color:var(--fg);font:15px/1.55 ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}",
  "main{width:100%;max-width:28rem;background:#fff;border:1px solid var(--line);border-radius:14px;padding:1.75rem;box-shadow:0 1px 2px rgba(0,0,0,.04),0 12px 32px -12px rgba(0,0,0,.12)}",
  "h1{font-size:1.25rem;line-height:1.3;letter-spacing:-.01em;margin:0 0 .75rem}",
  "a{color:var(--fg)}",
  "button{font:inherit;font-weight:500;padding:.6rem 1.1rem;border-radius:8px;border:1px solid #d4d4d4;background:#fff;color:var(--fg);cursor:pointer}",
  "button:hover{background:#f5f5f5}",
  "button.primary{background:var(--fg);color:#fff;border-color:var(--fg)}button.primary:hover{background:#404040}",
  ":focus-visible{outline:2px solid var(--accent);outline-offset:2px}",
  ".muted{color:var(--muted);font-size:.875rem}",
  "fieldset{border:1px solid var(--line);border-radius:10px;margin:1rem 0;padding:.75rem 1rem}",
  "legend{font-weight:600;padding:0 .25rem}",
  "label.tool{display:flex;gap:.6rem;margin:.6rem 0}label.tool small{display:block;color:var(--muted)}",
  "input[type=checkbox],input[type=radio]{accent-color:var(--fg)}",
  ".warn{background:#fffbeb;border:1px solid #fcd34d;border-radius:8px;padding:.6rem .8rem}",
  ".actions{display:flex;gap:.5rem;margin-top:1.25rem}.actions button{flex:1;padding:.7rem 1.1rem}form+form .actions{margin-top:.5rem}",
  "footer{margin-top:1.5rem;font-size:.75rem;color:#737373}",
].join("");

export function page(title: string, body: string, lang = "en"): string {
  const secured = lang === "fr" ? "Sécurisé par Vestibule" : "Secured by Vestibule";
  return `<!doctype html><html lang="${lang === "fr" ? "fr" : "en"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)} · Vestibule</title><style>${PAGE_CSS}</style></head><body><main>${body}</main><footer>${secured}</footer></body></html>`;
}

function errorPage(error: string, description: string): string {
  return page("Something went wrong", `<h1>Something went wrong</h1><p>${escapeHtml(description || error)}</p><p class="muted">Error code: ${escapeHtml(error)}</p>`);
}

export { escapeHtml };
