/**
 * Verifies the Agent Gate user assertion (ADR-2): the ~15 lines a business adds
 * to its API. The gateway signs one short-lived JWT per call; the `sub` claim is
 * the customer id this shop gave Agent Gate at sign-in (the handoff `sub`).
 */
import { errors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";

export interface AssertionOptions {
  /** The gateway's public keys (createRemoteJWKSet on `${GATEWAY_ISSUER}/.well-known/jwks.json`). */
  jwks: JWTVerifyGetKey;
  /** The gateway: the assertion's `iss`. */
  issuer: string;
  /** This API's origin: the assertion's `aud`. */
  audience: string;
  now?: () => number;
}

export interface Assertion {
  sub: string;
  clientId: string;
  project: string;
  tool: string;
  consentId: string;
  jti: string;
}

export class AssertionError extends Error {}

/** Checks one assertion. Each `jti` is accepted once (the gateway makes a new one per call). */
export function createAssertionVerifier(opts: AssertionOptions) {
  const now = opts.now ?? Date.now;
  const seen = new Map<string, number>();
  return async (token: string): Promise<Assertion> => {
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, opts.jwks, {
        issuer: opts.issuer,
        audience: opts.audience,
        typ: "agent-gate+jwt",
        algorithms: ["ES256"],
        requiredClaims: ["sub", "exp", "iat", "jti"],
        maxTokenAge: "120s",
        clockTolerance: 5,
        currentDate: new Date(now()),
      }));
    } catch (e) {
      throw new AssertionError(e instanceof errors.JOSEError ? e.code : "invalid");
    }
    const t = now();
    for (const [jti, until] of seen) if (until <= t) seen.delete(jti);
    if (seen.has(payload.jti!)) throw new AssertionError("replayed");
    seen.set(payload.jti!, t + 125_000);
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    return {
      sub: payload.sub!,
      clientId: str(payload.client_id),
      project: str(payload.project),
      tool: str(payload.tool),
      consentId: str(payload.consent_id),
      jti: payload.jti!,
    };
  };
}
