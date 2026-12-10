/** Test helpers: an in-process stand-in for apps/auth's token signing. Not used at runtime. */
import { randomUUID } from "node:crypto";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import type { InMemoryStore } from "./store.ts";

export const TEST_ISSUER = "https://auth.test";
export const TEST_GATEWAY = "https://gateway.test";

export interface TestAuthority {
  jwks: JWTVerifyGetKey;
  /** Signs an access token like apps/auth does (RFC 9068). */
  sign(claims: Record<string, unknown>, opts?: { aud?: string; iss?: string; typ?: string; expiresIn?: string }): Promise<string>;
  /** Records an active consent for every (or the given) tool of a project and returns a token for it. */
  grant(store: InMemoryStore, slug: string, opts?: { toolNames?: string[]; scope?: string }): Promise<{ token: string; consentId: string; endUserId: string }>;
}

export async function createTestAuthority(): Promise<TestAuthority> {
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const kid = "test-key";
  const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid, alg: "ES256", use: "sig" }] });
  const sign: TestAuthority["sign"] = (claims, opts = {}) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "ES256", kid, typ: opts.typ ?? "at+jwt" })
      .setIssuer(opts.iss ?? TEST_ISSUER)
      .setAudience(opts.aud ?? "")
      .setIssuedAt()
      .setJti(randomUUID())
      .setExpirationTime(opts.expiresIn ?? "15m")
      .sign(privateKey);
  return {
    jwks,
    sign,
    async grant(store, slug, opts = {}) {
      const project = store.projects.find((p) => p.slug === slug);
      if (!project) throw new Error(`no project ${slug}`);
      const tools = project.tools.filter((t) => !opts.toolNames || opts.toolNames.includes(t.name));
      const consentId = randomUUID();
      const endUserId = randomUUID();
      store.consents.set(consentId, {
        id: consentId,
        projectId: project.id,
        endUserId,
        externalSubject: `customer-${endUserId.slice(0, 8)}`,
        scopes: (opts.scope ?? "tools.read").split(" "),
        expiresAt: Date.now() + 90 * 86_400_000,
        toolIds: tools.map((t) => t.id),
        status: "active",
      });
      const token = await sign(
        { sub: endUserId, client_id: "test-client", scope: opts.scope ?? "tools.read", consent_id: consentId },
        { aud: `${TEST_GATEWAY}/mcp/${slug}` },
      );
      return { token, consentId, endUserId };
    },
  };
}
