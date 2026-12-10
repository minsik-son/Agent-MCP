/**
 * OIDC federation connector (ADR-1, PR-19).
 *
 * For businesses whose users already sign in with a hosted identity provider
 * (Auth0, Clerk, Google, Cognito, Keycloak...). We act as a plain OIDC relying
 * party with `openid-client`:
 *
 * 1. Authorization code + PKCE (S256) with fresh `state` and `nonce`. The
 *    state is stored server-side against the interaction for 10 minutes.
 * 2. The provider redirects to `<issuer>/oidc/callback`, one URL for every
 *    project, which the business registers in its provider.
 * 3. The callback only finds the interaction for the state and bounces the
 *    browser to `/interaction/<uid>/oidc`, where its interaction cookie proves
 *    it is the browser that started (login CSRF).
 * 4. `openid-client` exchanges the code and checks `state`, `iss` (RFC 9207 and
 *    the ID token), `aud`, the signature and `nonce`. The ID token `sub`
 *    becomes `end_users.external_subject`.
 *
 * We only ask for `openid`: Agent Gate needs a stable user id, not a profile.
 */
import { createHash } from "node:crypto";
import * as client from "openid-client";
import type { SafeFetcher } from "@agent-gate/core/net";
import type { PayloadStore } from "../adapter.ts";
import { sha256 } from "../hash.ts";
import { IdentityError, MAX_SUBJECT_LENGTH } from "./connector.ts";

export const OIDC_REQUEST_TTL_S = 10 * 60;
const REQUEST_KIND = "OidcRequest";
const METADATA_TTL_MS = 10 * 60_000;
const TIMEOUT_S = 5;

export interface OidcSettings {
  issuer: string;
  clientId: string;
  /** Decrypted client secret. */
  clientSecret: string;
}

interface OidcRequestRecord {
  uid: string;
  projectId: string;
  codeVerifier: string;
  nonce: string;
  /** Settings the request started with; a changed connector invalidates it. */
  settingsHash: string;
}

const settingsHash = (s: OidcSettings) =>
  createHash("sha256").update(JSON.stringify([s.issuer, s.clientId, s.clientSecret])).digest("base64url");

/** Maps openid-client failures to short codes for logs; messages stay generic. */
function toIdentityError(e: unknown): IdentityError {
  if (e instanceof IdentityError) return e;
  if (e instanceof client.AuthorizationResponseError) {
    return new IdentityError(`idp_${e.error}`.slice(0, 60), "Sign-in was cancelled or refused by your account provider.");
  }
  // oauth4webapi names the failed check in the cause, e.g. 'unexpected ID Token "nonce" claim value'.
  const detail = (e as { cause?: { message?: unknown } })?.cause?.message;
  const claim = typeof detail === "string" ? /"(state|nonce|iss|aud|azp|sub)"/.exec(detail)?.[1] : undefined;
  return new IdentityError(claim ? `${claim}_mismatch` : "oidc_failed", "The sign-in response could not be verified.");
}

export interface OidcConnectorOptions {
  fetcher: SafeFetcher;
  /** Our callback URL: `<issuer>/oidc/callback`. */
  redirectUri: string;
  /** Plain http and loopback providers, for development and tests only. */
  allowInsecure: boolean;
}

export class OidcConnector {
  private readonly opts: OidcConnectorOptions;
  private readonly metadata = new Map<string, { at: number; server: client.ServerMetadata }>();

  constructor(opts: OidcConnectorOptions) {
    this.opts = opts;
  }

  private readonly fetch: client.CustomFetch = (url, init) =>
    this.opts.fetcher.fetch(url, {
      method: init.method,
      headers: init.headers,
      // openid-client sends form bodies (URLSearchParams) or nothing.
      body: init.body as never,
      signal: init.signal,
    }) as unknown as Promise<Response>;

  /** Fetches (and caches) the provider's discovery document. Throws IdentityError. */
  async discover(issuer: string): Promise<client.ServerMetadata> {
    const hit = this.metadata.get(issuer);
    if (hit && Date.now() - hit.at < METADATA_TTL_MS) return hit.server;
    try {
      const config = await client.discovery(new URL(issuer), "agent-gate-discovery", undefined, undefined, {
        [client.customFetch]: this.fetch,
        execute: this.opts.allowInsecure ? [client.allowInsecureRequests] : [],
        timeout: TIMEOUT_S,
      });
      const server = { ...config.serverMetadata() } as client.ServerMetadata;
      if (!server.authorization_endpoint || !server.token_endpoint || !server.jwks_uri) {
        throw new IdentityError("discovery_incomplete", "The provider's discovery document is missing endpoints.");
      }
      this.metadata.set(issuer, { at: Date.now(), server });
      return server;
    } catch (e) {
      if (e instanceof IdentityError) throw e;
      throw new IdentityError("discovery_failed", "Could not read the provider's OpenID configuration.");
    }
  }

  private async configuration(settings: OidcSettings): Promise<client.Configuration> {
    const server = await this.discover(settings.issuer);
    const methods = server.token_endpoint_auth_methods_supported;
    // Spec default is client_secret_basic; Auth0 apps often only allow post.
    const auth =
      !methods || methods.includes("client_secret_basic")
        ? client.ClientSecretBasic(settings.clientSecret)
        : client.ClientSecretPost(settings.clientSecret);
    const config = new client.Configuration(server, settings.clientId, undefined, auth);
    config[client.customFetch] = this.fetch;
    config.timeout = TIMEOUT_S;
    if (this.opts.allowInsecure) client.allowInsecureRequests(config);
    return config;
  }

  /** Starts a sign-in for one interaction; returns the provider URL to send the browser to. */
  async start(payloads: PayloadStore, settings: OidcSettings, interaction: { uid: string; projectId: string }): Promise<string> {
    const config = await this.configuration(settings);
    const state = client.randomState();
    const nonce = client.randomNonce();
    const codeVerifier = client.randomPKCECodeVerifier();
    const record: OidcRequestRecord = {
      uid: interaction.uid,
      projectId: interaction.projectId,
      codeVerifier,
      nonce,
      settingsHash: settingsHash(settings),
    };
    await payloads.set(REQUEST_KIND, sha256(state), {
      payload: record as never,
      grantId: null,
      userCode: null,
      uid: null,
      expiresAt: Date.now() + OIDC_REQUEST_TTL_S * 1000,
      consumedAt: null,
    });
    return client
      .buildAuthorizationUrl(config, {
        redirect_uri: this.opts.redirectUri,
        scope: "openid",
        state,
        nonce,
        code_challenge: await client.calculatePKCECodeChallenge(codeVerifier),
        code_challenge_method: "S256",
      })
      .toString();
  }

  /** Which interaction a callback belongs to (by state), or null. Trusts nothing else yet. */
  async interactionForState(payloads: PayloadStore, state: string): Promise<string | null> {
    if (!state || state.length > 200) return null;
    const row = await payloads.get(REQUEST_KIND, sha256(state));
    if (!row || (row.expiresAt !== null && row.expiresAt <= Date.now())) return null;
    return (row.payload as unknown as OidcRequestRecord).uid;
  }

  /**
   * Completes the sign-in. `query` is the provider's callback query string.
   * Returns the provider's `sub` for this user.
   */
  async finish(input: {
    payloads: PayloadStore;
    settings: OidcSettings;
    projectId: string;
    /** The interaction uid proven by this browser's interaction cookie. */
    interactionUid: string;
    query: URLSearchParams;
  }): Promise<string> {
    const state = input.query.get("state") ?? "";
    const key = sha256(state);
    const row = state ? await input.payloads.get(REQUEST_KIND, key) : undefined;
    const record = row?.payload as unknown as OidcRequestRecord | undefined;
    if (
      !row ||
      !record ||
      (row.expiresAt !== null && row.expiresAt <= Date.now()) ||
      record.uid !== input.interactionUid ||
      record.projectId !== input.projectId
    ) {
      throw new IdentityError("state_mismatch", "The sign-in response is not for this request.");
    }
    // One state, one attempt, whatever happens next.
    await input.payloads.delete(REQUEST_KIND, key);
    if (record.settingsHash !== settingsHash(input.settings)) {
      throw new IdentityError("settings_changed", "Sign-in settings changed. Please try again.");
    }

    let sub: string | undefined;
    try {
      const config = await this.configuration(input.settings);
      const currentUrl = new URL(this.opts.redirectUri);
      for (const [k, v] of input.query) currentUrl.searchParams.append(k, v);
      const tokens = await client.authorizationCodeGrant(config, currentUrl, {
        expectedState: state,
        expectedNonce: record.nonce,
        pkceCodeVerifier: record.codeVerifier,
        idTokenExpected: true,
      });
      sub = tokens.claims()?.sub;
    } catch (e) {
      throw toIdentityError(e);
    }
    if (!sub || sub.length > MAX_SUBJECT_LENGTH) {
      throw new IdentityError("bad_sub", "Your account provider did not return a valid user id.");
    }
    return sub;
  }
}
