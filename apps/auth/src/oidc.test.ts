/**
 * OIDC federation (PR-19) against a real OpenID provider running locally.
 * The test IdP is a second oidc-provider instance, standing in for the
 * business's Auth0 / Clerk / Keycloak tenant.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import Provider from "oidc-provider";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp, type AppConfig } from "./app.ts";
import { Envelope } from "./crypto/envelope.ts";
import { sha256 } from "./hash.ts";
import { InMemoryAuthStore } from "./store.ts";
import { Browser, pkce } from "./testing.ts";

const GATEWAY = "https://gateway.example";
const PROJECT_ID = "6f9f6a1e-0000-4000-8000-0000000000a1";
const RESOURCE = `${GATEWAY}/mcp/maple`;
const REDIRECT = "http://127.0.0.1:9999/callback";
const CONSOLE_TOKEN = "console-user-token";
const IDP_CLIENT_ID = "agent-gate";
const IDP_CLIENT_SECRET = "idp-client-secret-0123456789-abcdefghij";

let server: Server;
let idpServer: Server;
let issuer: string;
let idpIssuer: string;
let clientId: string;
/** Who is "signed in" at the IdP for the next login. */
let idpUser = "idp-user-42";

const store = new InMemoryAuthStore([{ id: PROJECT_ID, slug: "maple", name: "Maple Shop" }]);
store.consoleTokens.set(CONSOLE_TOKEN, "owner-1");
store.members.set("owner-1", new Set([PROJECT_ID]));

const internal = (path: string, body: unknown) =>
  fetch(`${issuer}/internal/projects/${path}`, {
    method: "PUT",
    headers: { "content-type": "application/json", authorization: `Bearer ${CONSOLE_TOKEN}` },
    body: JSON.stringify(body),
  });

const listen = async (s: Server) => {
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
};

beforeAll(async () => {
  server = createServer();
  idpServer = createServer();
  issuer = await listen(server);
  idpIssuer = await listen(idpServer);

  // The business's identity provider: signs the user in without a form and grants openid.
  const idp = new Provider(idpIssuer, {
    clients: [
      {
        client_id: IDP_CLIENT_ID,
        client_secret: IDP_CLIENT_SECRET,
        redirect_uris: [`${issuer}/oidc/callback`],
        token_endpoint_auth_method: "client_secret_basic",
      },
    ],
    findAccount: (_ctx, id) => ({ accountId: id, claims: () => ({ sub: id }) }),
    cookies: { keys: ["idp-cookie-key"] },
    features: { devInteractions: { enabled: false } },
    interactions: { url: (_ctx, interaction) => `/i/${interaction.uid}` },
  });
  idpServer.on("request", async (req: IncomingMessage, res: ServerResponse) => {
    if (!req.url?.startsWith("/i/")) return idp.callback()(req, res);
    const details = await idp.interactionDetails(req, res);
    if (details.prompt.name === "login") {
      await idp.interactionFinished(req, res, { login: { accountId: idpUser } }, { mergeWithLastSubmission: false });
      return;
    }
    const grant = new idp.Grant({ accountId: details.session!.accountId, clientId: IDP_CLIENT_ID });
    grant.addOIDCScope("openid");
    await idp.interactionFinished(req, res, { consent: { grantId: await grant.save() } }, { mergeWithLastSubmission: true });
  });

  const config: AppConfig = {
    NODE_ENV: "test",
    AUTH_ISSUER: issuer,
    GATEWAY_PUBLIC_URL: GATEWAY,
    AUTH_JWKS: undefined,
    AUTH_COOKIE_KEYS: ["test-cookie-key"],
    DEV_LOGIN_STUB: false,
    // The test IdP is plain http on loopback.
    ALLOW_PRIVATE_FETCH: true,
    DCR_PER_IP_PER_HOUR: 100,
  };
  server.on("request", createApp(config, store, new Envelope(new Map([[1, Buffer.alloc(32, 9)]]), 1)).app);

  const put = await internal(`${PROJECT_ID}/identity-connector`, {
    kind: "oidc",
    oidc_issuer: idpIssuer,
    oidc_client_id: IDP_CLIENT_ID,
    oidc_client_secret: IDP_CLIENT_SECRET,
  });
  expect(put.status).toBe(200);

  const reg = await fetch(`${issuer}/reg`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ application_type: "native", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }),
  });
  clientId = ((await reg.json()) as { client_id: string }).client_id;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await new Promise<void>((r) => idpServer.close(() => r()));
});

/** Starts an MCP client's authorization request; returns our browser and the IdP URL we were sent to. */
async function startLogin(browser = new Browser(issuer)) {
  const { challenge } = pkce();
  const q = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT,
    response_type: "code",
    scope: "tools.read",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: RESOURCE,
  });
  const auth = await browser.get(`/auth?${q}`);
  const interaction = await browser.get(auth.headers.get("location")!);
  expect(interaction.status).toBe(303);
  const uid = new URL(auth.headers.get("location")!, issuer).pathname.split("/").pop()!;
  return { browser, uid, idpUrl: new URL(interaction.headers.get("location")!) };
}

/** The user signs in at the IdP (its own cookies); returns the callback URL it sends them back to. */
async function signInAtIdp(idpUrl: URL): Promise<URL> {
  const idpBrowser = new Browser(idpIssuer);
  let next = idpUrl.toString();
  for (let i = 0; i < 10; i++) {
    const res = await idpBrowser.get(next);
    const location = res.headers.get("location");
    if (!location) throw new Error(`IdP stopped with ${res.status}: ${await res.text()}`);
    const url = new URL(location, next);
    if (url.toString().startsWith(`${issuer}/oidc/callback`)) return url;
    next = url.toString();
  }
  throw new Error("too many IdP redirects");
}

/** Follows our callback; returns where the browser lands (consent page, or a failure page). */
async function callback(browser: Browser, url: URL | string) {
  const first = await browser.get(url.toString());
  if (first.status !== 303) return { status: first.status, html: await first.text() };
  const second = await browser.get(first.headers.get("location")!);
  if (second.status !== 303) return { status: second.status, html: await second.text() };
  const resumed = await browser.get(second.headers.get("location")!);
  const consent = await browser.get(resumed.headers.get("location")!);
  return { status: consent.status, html: await consent.text() };
}

/** Runs fn and returns the rejection codes the server logged meanwhile. */
async function rejectionCodes(fn: () => Promise<void>) {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await fn();
    return warn.mock.calls.map((c) => (c[1] as { code?: string } | undefined)?.code);
  } finally {
    warn.mockRestore();
  }
}

/** Edits the server-side record of a pending sign-in, to simulate a provider that echoes the wrong nonce. */
async function tamperRequest(state: string, change: (record: Record<string, unknown>) => void) {
  const row = (await store.payloads.get("OidcRequest", sha256(state)))!;
  change(row.payload as unknown as Record<string, unknown>);
  await store.payloads.set("OidcRequest", sha256(state), row);
}

describe("OIDC federation (ADR-1, PR-19)", () => {
  it("sends the browser to the provider with PKCE, state and nonce, asking only for openid", async () => {
    const { idpUrl } = await startLogin();
    expect(idpUrl.origin).toBe(idpIssuer);
    expect(idpUrl.searchParams.get("client_id")).toBe(IDP_CLIENT_ID);
    expect(idpUrl.searchParams.get("redirect_uri")).toBe(`${issuer}/oidc/callback`);
    expect(idpUrl.searchParams.get("scope")).toBe("openid");
    expect(idpUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(idpUrl.searchParams.get("state")).toBeTruthy();
    expect(idpUrl.searchParams.get("nonce")).toBeTruthy();
  });

  it("signs in through the provider: its sub becomes the end user's external subject", async () => {
    idpUser = "idp-user-42";
    const { browser, idpUrl } = await startLogin();
    const back = await signInAtIdp(idpUrl);
    expect(back.searchParams.get("iss")).toBe(idpIssuer); // RFC 9207
    const result = await callback(browser, back);
    expect(result.status).toBe(200);
    expect(result.html).toContain("on your behalf");
    expect(store.endUsers.has(`${PROJECT_ID}/idp-user-42`)).toBe(true);
  });

  it("rejects an unknown state", async () => {
    const { browser, idpUrl } = await startLogin();
    const back = await signInAtIdp(idpUrl);
    back.searchParams.set("state", "not-a-state-we-issued");
    const result = await callback(browser, back);
    expect(result.status).toBe(400);
  });

  it("rejects a state from another login in the same browser", async () => {
    const browser = new Browser(issuer);
    const first = await startLogin(browser);
    const second = await startLogin(browser);
    const back = await signInAtIdp(first.idpUrl);
    // The first login's response cannot finish the second one.
    const codes = await rejectionCodes(async () => {
      const landing = await browser.get(`/interaction/${second.uid}/oidc?${back.searchParams}`);
      expect(landing.status).toBe(400);
      expect(await landing.text()).toContain("not for this request");
    });
    expect(codes).toEqual(["state_mismatch"]);
  });

  it("rejects a callback planted in another browser (login CSRF)", async () => {
    idpUser = "attacker";
    const attacker = await startLogin();
    const back = await signInAtIdp(attacker.idpUrl);
    idpUser = "idp-user-42";
    const result = await callback(new Browser(issuer), back);
    expect(result.status).toBe(400);
    expect(result.html).toContain("same browser");
    expect(store.endUsers.has(`${PROJECT_ID}/attacker`)).toBe(false);
  });

  it("rejects a nonce mismatch", async () => {
    idpUser = "nonce-victim";
    const { browser, idpUrl } = await startLogin();
    await tamperRequest(idpUrl.searchParams.get("state")!, (r) => {
      r.nonce = "a-different-nonce";
    });
    const back = await signInAtIdp(idpUrl);
    const codes = await rejectionCodes(async () => {
      const result = await callback(browser, back);
      expect(result.status).toBe(400);
      expect(result.html).toContain("could not be verified");
    });
    expect(codes).toEqual(["nonce_mismatch"]);
    expect(store.endUsers.has(`${PROJECT_ID}/nonce-victim`)).toBe(false);
  });

  it("rejects an iss mismatch (mix-up attack)", async () => {
    idpUser = "iss-victim";
    const { browser, idpUrl } = await startLogin();
    const back = await signInAtIdp(idpUrl);
    back.searchParams.set("iss", "https://evil-idp.example");
    const codes = await rejectionCodes(async () => {
      expect((await callback(browser, back)).status).toBe(400);
    });
    expect(codes).toEqual(["iss_mismatch"]);
    expect(store.endUsers.has(`${PROJECT_ID}/iss-victim`)).toBe(false);
  });

  it("uses each state once", async () => {
    idpUser = "idp-user-42";
    const { browser, idpUrl } = await startLogin();
    const back = await signInAtIdp(idpUrl);
    expect((await callback(browser, back)).status).toBe(200);
    const replay = await browser.get(back.toString());
    expect(replay.status).toBe(400);
  });

  it("shows a refusal from the provider as a failed sign-in", async () => {
    const { browser, idpUrl } = await startLogin();
    const back = new URL(`${issuer}/oidc/callback`);
    back.searchParams.set("error", "access_denied");
    back.searchParams.set("state", idpUrl.searchParams.get("state")!);
    back.searchParams.set("iss", idpIssuer);
    const result = await callback(browser, back);
    expect(result.status).toBe(400);
    expect(result.html).toContain("cancelled or refused");
  });
});

describe("console: OIDC settings", () => {
  it("refuses an issuer without a discovery document", async () => {
    const res = await internal(`${PROJECT_ID}/identity-connector`, {
      kind: "oidc",
      oidc_issuer: `${issuer}/not-an-idp`,
      oidc_client_id: "x",
      oidc_client_secret: "y",
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("invalid_issuer");
  });

  it("keeps the stored client secret when none is sent, and stores only ciphertext", async () => {
    const res = await internal(`${PROJECT_ID}/identity-connector`, { kind: "oidc", oidc_issuer: idpIssuer, oidc_client_id: IDP_CLIENT_ID });
    expect(res.status).toBe(200);
    const stored = store.secrets.get(`${PROJECT_ID}/oidc_client_secret/`)!;
    expect(stored.ciphertext.toString("hex")).not.toContain(Buffer.from(IDP_CLIENT_SECRET).toString("hex"));
    expect(JSON.stringify(store.adminEvents)).not.toContain(IDP_CLIENT_SECRET);
    expect(store.connectors.get(PROJECT_ID)).toMatchObject({ kind: "oidc", oidcIssuer: idpIssuer, oidcClientId: IDP_CLIENT_ID, connectUrl: null });
  });
});
