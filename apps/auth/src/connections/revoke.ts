/**
 * D-4 steps 2–3, shared by every way to revoke: mark the consent revoked (one
 * transaction with its consent_events row), then delete the oidc-provider
 * grant and every token issued under it, so refresh fails with invalid_grant.
 * The gateway stops honouring the consent when its 30-second cache expires.
 */
import type Provider from "oidc-provider";
import type { AuthStore, RevokeActor } from "../store.ts";

/** Ends an oidc-provider grant and every token issued under it. */
export async function destroyGrant(provider: Provider, store: AuthStore, grantId: string) {
  const grant = await provider.Grant.find(grantId);
  if (grant) await grant.destroy();
  await store.payloads.deleteByGrant(grantId);
}

export type Revoker = (projectId: string, consentId: string, actor: RevokeActor, endUserId?: string) => Promise<boolean>;

/** Returns false when no active consent matched (wrong project or user, or already ended). */
export function createRevoker(provider: Provider, store: AuthStore): Revoker {
  return async (projectId, consentId, actor, endUserId) => {
    const grantId = await store.revokeConsent(projectId, consentId, actor, endUserId);
    if (grantId === null) return false;
    if (grantId) await destroyGrant(provider, store, grantId);
    return true;
  };
}
