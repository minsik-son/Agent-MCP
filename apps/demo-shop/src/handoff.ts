/**
 * Signed handoff (ADR-1): the page Agent Gate sends a customer to when an AI
 * assistant asks to connect. The customer signs in here as usual, then this shop
 * signs a 60-second JWT saying who they are and sends the browser back.
 */
import { randomUUID } from "node:crypto";
import { exportJWK, importJWK, SignJWT, type JWK } from "jose";

export interface HandoffSigner {
  alg: "HS256" | "ES256";
  sign(claims: { sub: string; agRequest: string }): Promise<string>;
  /** ES256 only: the public keys Agent Gate checks the token with. */
  publicJwks(): Promise<{ keys: JWK[] }>;
}

export interface HandoffSettings {
  /** The project's slug: `iss`. */
  slug: string;
  /** Agent Gate's issuer: `aud`. */
  audience: string;
  /** HS256: the secret from the console, used as UTF-8 text. */
  secret?: string;
  /** ES256: a private JWKS, current key first. */
  jwks?: string;
}

export async function createHandoffSigner(s: HandoffSettings): Promise<HandoffSigner | null> {
  const base = (claims: { sub: string; agRequest: string }) =>
    new SignJWT({ ag_request: claims.agRequest })
      .setIssuer(s.slug)
      .setAudience(s.audience)
      .setSubject(claims.sub)
      .setIssuedAt()
      .setExpirationTime("60s")
      .setJti(randomUUID());

  if (s.secret) {
    const key = new TextEncoder().encode(s.secret);
    return {
      alg: "HS256",
      sign: (c) => base(c).setProtectedHeader({ alg: "HS256", typ: "JWT" }).sign(key),
      publicJwks: async () => ({ keys: [] }),
    };
  }
  if (s.jwks) {
    const keys = (JSON.parse(s.jwks) as { keys?: JWK[] }).keys ?? [];
    const current = keys[0];
    if (!current?.kid || !current.d) throw new Error("DEMO_HANDOFF_JWKS needs a private EC key with a kid first.");
    const privateKey = await importJWK({ ...current, alg: "ES256" }, "ES256");
    const publicKeys = await Promise.all(
      keys.map(async (k) => {
        const { d: _d, ...pub } = k;
        return { ...(await exportJWK(await importJWK({ ...pub, alg: "ES256" }, "ES256"))), kid: k.kid, alg: "ES256", use: "sig" };
      }),
    );
    return {
      alg: "ES256",
      sign: (c) => base(c).setProtectedHeader({ alg: "ES256", kid: current.kid!, typ: "JWT" }).sign(privateKey),
      publicJwks: async () => ({ keys: publicKeys }),
    };
  }
  return null;
}
