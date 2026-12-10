/**
 * The user assertion sent to the business's API on every tool call (ADR-2, B-02).
 *
 * An ES256 JWT, valid for 60 seconds, that tells the API which of its own
 * users the call is for (`sub` = end_users.external_subject). The business
 * verifies it with our JWKS (`/.well-known/jwks.json`) in about 15 lines.
 * Claim names are fixed: businesses' code depends on them.
 *
 * Keys: ASSERTION_JWKS holds the private JWKS (current key first, then the
 * next one, published ahead of rotation). Separate from apps/auth's keys.
 */
import { randomUUID } from "node:crypto";
import { exportJWK, generateKeyPair, importJWK, SignJWT, type CryptoKey, type JWK } from "jose";

export const ASSERTION_TYP = "agent-gate+jwt";
export const ASSERTION_LIFETIME_S = 60;

export interface AssertionInput {
  /** Origin of the project's upstream_base_url. */
  audience: string;
  /** end_users.external_subject */
  subject: string;
  clientId: string;
  project: string;
  tool: string;
  consentId: string;
  /** Becomes the jti. */
  requestId: string;
}

export interface AssertionSigner {
  sign(input: AssertionInput): Promise<string>;
  /** Public keys only, for /.well-known/jwks.json. */
  readonly publicJwks: { keys: JWK[] };
}

const PRIVATE_MEMBERS = ["d", "p", "q", "dp", "dq", "qi", "k"];

function publicPart(jwk: JWK): JWK {
  const out: JWK = { ...jwk };
  for (const m of PRIVATE_MEMBERS) delete (out as Record<string, unknown>)[m];
  return { ...out, use: "sig", alg: "ES256" };
}

export async function createAssertionSigner(issuer: string, jwksJson: string | undefined): Promise<AssertionSigner> {
  let keys: JWK[];
  if (jwksJson) {
    keys = (JSON.parse(jwksJson) as { keys: JWK[] }).keys;
    if (!keys?.length) throw new Error("ASSERTION_JWKS has no keys.");
    for (const k of keys) {
      if (k.kty !== "EC" || k.crv !== "P-256" || !k.kid) throw new Error("ASSERTION_JWKS keys must be EC P-256 with a kid.");
    }
    if (!keys[0]!.d) throw new Error("The first ASSERTION_JWKS key must be a private key.");
  } else {
    // Development only (config refuses this in production): a fresh key per start.
    const { privateKey } = await generateKeyPair("ES256", { extractable: true });
    keys = [{ ...(await exportJWK(privateKey)), kid: `dev-${randomUUID()}` }];
  }
  const current = keys[0]!;
  const signingKey = (await importJWK({ ...current, alg: "ES256" }, "ES256")) as CryptoKey;
  const publicJwks = { keys: keys.map(publicPart) };

  return {
    publicJwks,
    sign: (a) =>
      new SignJWT({ client_id: a.clientId, project: a.project, tool: a.tool, consent_id: a.consentId })
        .setProtectedHeader({ alg: "ES256", kid: current.kid!, typ: ASSERTION_TYP })
        .setIssuer(issuer)
        .setAudience(a.audience)
        .setSubject(a.subject)
        .setIssuedAt()
        .setExpirationTime(`${ASSERTION_LIFETIME_S}s`)
        .setJti(a.requestId)
        .sign(signingKey),
  };
}
