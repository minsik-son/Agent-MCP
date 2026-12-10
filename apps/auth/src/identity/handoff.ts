/**
 * Signed handoff connector (ADR-1, PR-09).
 *
 * 1. We redirect the browser to the business's `connect_url?ag_request=<id>`.
 *    The id is 32 random bytes, stored server-side against the interaction
 *    for 10 minutes.
 * 2. The business, using its own login session, signs a JWT and redirects to
 *    `<issuer>/handoff/callback?token=<JWT>`.
 * 3. We verify all six checks below before the user can reach the consent
 *    screen. Any failure stops the flow.
 */
import { randomBytes } from "node:crypto";
import { createRemoteJWKSet, customFetch, decodeJwt, errors as joseErrors, jwtVerify, type JWTPayload } from "jose";
import type { SafeFetcher } from "@agent-gate/core/net";
import type { PayloadStore } from "../adapter.ts";
import { sha256 } from "../hash.ts";
import type { IdentityConnectorRow } from "../store.ts";
import { IdentityError, MAX_SUBJECT_LENGTH } from "./connector.ts";

export const HANDOFF_REQUEST_TTL_S = 10 * 60;
export const HANDOFF_MAX_LIFETIME_S = 60;
const REQUEST_KIND = "HandoffRequest";
const JTI_KIND = "HandoffJti";

interface HandoffRequestRecord {
  uid: string;
  projectId: string;
}

/** Starts a handoff for one interaction; returns the URL to send the browser to. */
export async function startHandoff(
  payloads: PayloadStore,
  connector: IdentityConnectorRow,
  interaction: { uid: string; projectId: string },
): Promise<string> {
  if (!connector.connectUrl) throw new IdentityError("not_configured", "This project has no connect URL.");
  const requestId = randomBytes(32).toString("base64url");
  await payloads.set(REQUEST_KIND, sha256(requestId), {
    payload: { uid: interaction.uid, projectId: interaction.projectId } as never,
    grantId: null,
    userCode: null,
    uid: null,
    expiresAt: Date.now() + HANDOFF_REQUEST_TTL_S * 1000,
    consumedAt: null,
  });
  const url = new URL(connector.connectUrl);
  url.searchParams.set("ag_request", requestId);
  return url.toString();
}

/**
 * Finds which interaction a callback token belongs to, without trusting the
 * token yet: it only decides where to send the browser so its interaction
 * cookie can be checked. Returns null for anything unknown or expired.
 */
export async function interactionForToken(payloads: PayloadStore, token: string): Promise<string | null> {
  let requestId: unknown;
  try {
    requestId = decodeJwt(token).ag_request;
  } catch {
    return null;
  }
  if (typeof requestId !== "string" || requestId.length > 100) return null;
  const row = await payloads.get(REQUEST_KIND, sha256(requestId));
  if (!row || (row.expiresAt !== null && row.expiresAt <= Date.now())) return null;
  return (row.payload as unknown as HandoffRequestRecord).uid;
}

export interface VerifyHandoffInput {
  token: string;
  /** Our issuer: the token's `aud`. */
  issuer: string;
  project: { id: string; slug: string };
  connector: IdentityConnectorRow;
  /** The interaction uid proven by this browser's interaction cookie. */
  interactionUid: string;
  payloads: PayloadStore;
  /** Loads the project's HS256 secret (decrypted). */
  loadSecret: () => Promise<string | null>;
  /** SSRF-safe fetch for the business's JWKS. */
  fetcher: SafeFetcher;
}

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function remoteJwks(url: string, fetcher: SafeFetcher) {
  let set = jwksCache.get(url);
  if (!set) {
    set = createRemoteJWKSet(new URL(url), {
      timeoutDuration: 5_000,
      cooldownDuration: 30_000,
      cacheMaxAge: 10 * 60_000,
      [customFetch]: (u, init) =>
        fetcher.fetch(u, { headers: Object.fromEntries(init.headers), signal: init.signal }) as unknown as Promise<Response>,
    });
    jwksCache.set(url, set);
  }
  return set;
}

/** Runs the six ADR-1 checks. Returns the business's user id (`sub`). */
export async function verifyHandoff(input: VerifyHandoffInput): Promise<string> {
  const { connector, project } = input;
  let payload: JWTPayload;

  // Check 1: signature, with the algorithm the business configured (no alg switching).
  // Check 2: aud is us. Check 3: not expired. Also iss = project slug.
  try {
    const options = { audience: input.issuer, issuer: project.slug, requiredClaims: ["iat", "exp", "jti", "sub"], clockTolerance: 5 };
    if (connector.handoffAlg === "HS256") {
      const secret = await input.loadSecret();
      if (!secret) throw new IdentityError("not_configured", "This project has no handoff secret yet.");
      ({ payload } = await jwtVerify(input.token, new TextEncoder().encode(secret), { ...options, algorithms: ["HS256"] }));
    } else if (connector.handoffAlg === "ES256" && connector.handoffJwksUrl) {
      ({ payload } = await jwtVerify(input.token, remoteJwks(connector.handoffJwksUrl, input.fetcher), { ...options, algorithms: ["ES256"] }));
    } else {
      throw new IdentityError("not_configured", "This project's sign-in connection is incomplete.");
    }
  } catch (e) {
    if (e instanceof IdentityError) throw e;
    if (e instanceof joseErrors.JWTExpired) throw new IdentityError("expired", "The sign-in link has expired. Please try again.");
    if (e instanceof joseErrors.JWTClaimValidationFailed) throw new IdentityError(`claim_${e.claim}`, "The sign-in response was not valid.");
    throw new IdentityError("bad_signature", "The sign-in response could not be verified.");
  }

  // The business must issue short-lived tokens: exp at most 60 s after iat.
  if (payload.exp! - payload.iat! > HANDOFF_MAX_LIFETIME_S) {
    throw new IdentityError("lifetime", "The sign-in response lives too long.");
  }

  // Check 6: a usable subject. (Emails are discouraged; the console warns about them.)
  const sub = payload.sub!;
  if (sub.length < 1 || sub.length > MAX_SUBJECT_LENGTH) throw new IdentityError("bad_sub", "The sign-in response has no valid user id.");

  // Check 5: ag_request is the request this browser started (its interaction cookie proves the uid).
  const requestId = payload.ag_request;
  if (typeof requestId !== "string") throw new IdentityError("no_request", "The sign-in response is not for this request.");
  const request = await input.payloads.get(REQUEST_KIND, sha256(requestId));
  const record = request?.payload as unknown as HandoffRequestRecord | undefined;
  if (
    !request ||
    (request.expiresAt !== null && request.expiresAt <= Date.now()) ||
    record?.uid !== input.interactionUid ||
    record.projectId !== project.id
  ) {
    throw new IdentityError("request_mismatch", "The sign-in response is not for this request.");
  }

  // Check 4: jti not used before (remembered past the token's lifetime).
  const jtiKey = sha256(`${project.id}:${String(payload.jti)}`);
  if (await input.payloads.get(JTI_KIND, jtiKey)) throw new IdentityError("replay", "This sign-in response was already used.");
  await input.payloads.set(JTI_KIND, jtiKey, {
    payload: {} as never,
    grantId: null,
    userCode: null,
    uid: null,
    expiresAt: Date.now() + 2 * HANDOFF_MAX_LIFETIME_S * 1000,
    consumedAt: null,
  });
  // One request, one login.
  await input.payloads.delete(REQUEST_KIND, sha256(requestId));
  return sub;
}
