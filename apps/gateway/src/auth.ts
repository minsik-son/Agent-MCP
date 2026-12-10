/**
 * Bearer token checks for the MCP endpoint (B-01, D-3 steps 2–3).
 *
 * Access tokens are ES256 JWTs (RFC 9068, `typ: at+jwt`) from apps/auth. The
 * audience is this project's MCP URL exactly, so a token for project A never
 * works on project B. The token names a consent; the consent (cached for 30
 * seconds) decides which tools the user allowed.
 */
import { createRemoteJWKSet, errors as joseErrors, jwtVerify, type JWTVerifyGetKey } from "jose";

export const READ_SCOPE = "tools.read";
/** Write tools (PR-21): also need a per-call approval. */
export const WRITE_SCOPE = "tools.write";

const trimSlash = (url: string) => url.replace(/\/+$/, "");

/** The MCP endpoint, which is also the OAuth `resource` and the token `aud` (ADR-11). */
export const resourceUrl = (publicUrl: string, slug: string) => `${trimSlash(publicUrl)}/mcp/${slug}`;

/** RFC 9728 Protected Resource Metadata for one project. */
export const metadataUrl = (publicUrl: string, slug: string) =>
  `${trimSlash(publicUrl)}/.well-known/oauth-protected-resource/mcp/${slug}`;

export class AuthError extends Error {
  readonly status: 401 | 403;
  /** RFC 6750 error code; absent when no token was sent at all. */
  readonly error: "invalid_token" | "insufficient_scope" | undefined;
  constructor(status: 401 | 403, error: AuthError["error"], message: string) {
    super(message);
    this.status = status;
    this.error = error;
  }
}

/** `WWW-Authenticate` for a 401/403, pointing clients at the metadata (MCP authorization, RFC 9728). */
export function wwwAuthenticate(publicUrl: string, slug: string, err?: AuthError): string {
  const parts = [`resource_metadata="${metadataUrl(publicUrl, slug)}"`, `scope="${READ_SCOPE}"`];
  if (err?.error) parts.push(`error="${err.error}"`, `error_description="${err.message.replace(/"/g, "'")}"`);
  return `Bearer ${parts.join(", ")}`;
}

export interface AccessToken {
  /** end_users.id */
  sub: string;
  consentId: string;
  clientId: string;
  scopes: string[];
}

export interface TokenVerifier {
  verify(authorization: string | undefined, audience: string): Promise<AccessToken>;
}

export function createTokenVerifier(opts: { issuer: string; jwks: JWTVerifyGetKey }): TokenVerifier {
  return {
    async verify(authorization, audience) {
      const match = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/.exec(authorization ?? "");
      if (!match) throw new AuthError(401, undefined, "An access token is required.");
      try {
        const { payload } = await jwtVerify(match[1]!, opts.jwks, {
          issuer: opts.issuer,
          audience,
          algorithms: ["ES256"],
          typ: "at+jwt",
          requiredClaims: ["sub", "exp", "consent_id", "client_id"],
          clockTolerance: 5,
        });
        if (typeof payload.consent_id !== "string" || typeof payload.client_id !== "string") {
          throw new AuthError(401, "invalid_token", "The access token is not valid.");
        }
        return {
          sub: payload.sub!,
          consentId: payload.consent_id,
          clientId: payload.client_id,
          scopes: typeof payload.scope === "string" ? payload.scope.split(" ") : [],
        };
      } catch (e) {
        if (e instanceof AuthError) throw e;
        if (e instanceof joseErrors.JWTExpired) throw new AuthError(401, "invalid_token", "The access token has expired.");
        throw new AuthError(401, "invalid_token", "The access token is not valid.");
      }
    },
  };
}

/** The authorization server's signing keys: cached 10 minutes, refetched for an unknown kid at most once a minute (ADR-5). */
export function remoteJwks(url: string): JWTVerifyGetKey {
  return createRemoteJWKSet(new URL(url), { cacheMaxAge: 10 * 60_000, cooldownDuration: 60_000, timeoutDuration: 5_000 });
}
