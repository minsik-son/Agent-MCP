/** Revocation and connection management (PR-15, D-4). */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, type AppConfig } from "./app.ts";
import { Envelope } from "./crypto/envelope.ts";
import { InMemoryAuthStore } from "./store.ts";
import { Browser, defaultConsentForm, pkce, TEST_TOOLS } from "./testing.ts";

const GATEWAY = "https://gateway.example";
const PROJECT_ID = "7a000000-0000-4000-8000-000000000001";
const RESOURCE = `${GATEWAY}/mcp/maple`;
const REDIRECT = "http://127.0.0.1:9999/callback";
const CONSOLE_TOKEN = "console-token";
const OUTSIDER_TOKEN = "outsider-token";

let server: Server;
let issuer: string;
const store = new InMemoryAuthStore([{ id: PROJECT_ID, slug: "maple", name: "Maple Shop" }]);
store.tools.set(PROJECT_ID, TEST_TOOLS);
store.consoleTokens.set(CONSOLE_TOKEN, "owner-1");
store.members.set("owner-1", new Set([PROJECT_ID]));
store.consoleTokens.set(OUTSIDER_TOKEN, "outsider");
store.members.set("outsider", new Set());

beforeAll(async () => {
  server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config: AppConfig = {
    NODE_ENV: "test",
    AUTH_ISSUER: issuer,
    GATEWAY_PUBLIC_URL: GATEWAY,
    AUTH_JWKS: undefined,
    AUTH_COOKIE_KEYS: ["test-cookie-key"],
    DEV_LOGIN_STUB: true,
    ALLOW_PRIVATE_FETCH: false,
    DCR_PER_IP_PER_HOUR: 100,
  };
  server.on("request", createApp(config, store, new Envelope(new Map([[1, Buffer.alloc(32, 4)]]), 1)).app);
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

const tokenPost = (path: string, body: Record<string, string>) =>
  fetch(`${issuer}${path}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });

/** Registers a client, consents with the development sign-in, returns its tokens and consent. */
async function connect(name = "Test Agent") {
  const reg = await fetch(`${issuer}/reg`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: name,
      application_type: "native",
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  const clientId = ((await reg.json()) as { client_id: string }).client_id;
  const browser = new Browser(issuer);
  const { verifier, challenge } = pkce();
  const q = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT,
    response_type: "code",
    scope: "tools.read",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: RESOURCE,
  });
  let res = await browser.get(`/auth?${q}`);
  for (let i = 0; i < 10; i++) {
    const location = res.headers.get("location");
    if (!location) throw new Error(`stuck at ${res.status}`);
    if (location.startsWith(REDIRECT)) {
      const code = new URL(location).searchParams.get("code")!;
      const tokens = (await (
        await tokenPost("/token", { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier })
      ).json()) as Record<string, string>;
      const consentId = JSON.parse(Buffer.from(tokens.access_token!.split(".")[1]!, "base64url").toString()).consent_id as string;
      return { clientId, refreshToken: tokens.refresh_token!, consentId };
    }
    const url = new URL(location, issuer);
    if (/^\/interaction\/[^/]+$/.test(url.pathname)) {
      const html = await (await browser.get(url.pathname)).text();
      res = html.includes("/login") ? await browser.post(`${url.pathname}/login`) : await browser.post(`${url.pathname}/confirm`, defaultConsentForm(html));
      continue;
    }
    res = await browser.get(url.toString());
  }
  throw new Error("never finished");
}

const refresh = async (clientId: string, refreshToken: string) =>
  (await (await tokenPost("/token", { grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId })).json()) as Record<string, string>;

/** Signs in to "Your connections" with the development sign-in. */
async function signIn() {
  const browser = new Browser(issuer);
  const start = await browser.get("/connections?project=maple");
  const uid = /name="uid" value="([^"]+)"/.exec(await start.text())![1]!;
  const done = await browser.post("/connections/dev-login", new URLSearchParams({ uid }).toString());
  expect(done.headers.get("location")).toBe("/connections?project=maple");
  return browser;
}

const csrfOf = (html: string) => /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? "";

describe("end users revoke from \"Your connections\" (D-4)", () => {
  it("lists only the user's own connections and revokes one; refresh then fails", async () => {
    const mine = await connect("Claude Desktop");
    // Someone else's consent in the same project.
    store.consents.push({
      id: "7a000000-0000-4000-8000-0000000000ff",
      projectId: PROJECT_ID,
      endUserId: "someone-else",
      clientId: mine.clientId,
      oidcGrantId: "other-grant",
      scopes: ["tools.read"],
      status: "active",
      expiresAt: Date.now() + 86_400_000,
      locale: "en",
    });

    const browser = await signIn();
    const html = await (await browser.get("/connections?project=maple")).text();
    expect(html).toContain("Claude Desktop");
    expect(html).toContain("list_orders");
    expect(html).toContain(mine.consentId);
    expect(html).not.toContain("7a000000-0000-4000-8000-0000000000ff");

    // Trying to revoke someone else's consent does nothing.
    await browser.post("/connections/revoke", new URLSearchParams({ project: "maple", consent_id: "7a000000-0000-4000-8000-0000000000ff", csrf: csrfOf(html) }).toString());
    expect(store.consents.find((c) => c.id === "7a000000-0000-4000-8000-0000000000ff")!.status).toBe("active");

    const res = await browser.post("/connections/revoke", new URLSearchParams({ project: "maple", consent_id: mine.consentId, csrf: csrfOf(html) }).toString());
    expect(res.status).toBe(303);
    expect(store.consents.find((c) => c.id === mine.consentId)).toMatchObject({ status: "revoked", revokedBy: "user" });
    expect(store.consentEvents.some((e) => e.consentId === mine.consentId && e.event === "revoked")).toBe(true);
    expect((await refresh(mine.clientId, mine.refreshToken)).error).toBe("invalid_grant");

    const after = await (await browser.get(res.headers.get("location")!)).text();
    expect(after).toContain("can no longer use your account");
    expect(after).not.toContain(mine.consentId);
  });

  it("refuses a revoke without the form's CSRF token or a session", async () => {
    const mine = await connect();
    const browser = await signIn();
    const bad = await browser.post("/connections/revoke", new URLSearchParams({ project: "maple", consent_id: mine.consentId, csrf: "nope" }).toString());
    expect(bad.status).toBe(403);
    const anon = await new Browser(issuer).post("/connections/revoke", new URLSearchParams({ project: "maple", consent_id: mine.consentId }).toString());
    expect(anon.status).toBe(403);
    expect(store.consents.find((c) => c.id === mine.consentId)!.status).toBe("active");
  });

  it("links to the connections page from the consent screen", async () => {
    const browser = new Browser(issuer);
    const { challenge } = pkce();
    const reg = await fetch(`${issuer}/reg`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ application_type: "native", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", grant_types: ["authorization_code"], response_types: ["code"] }),
    });
    const clientId = ((await reg.json()) as { client_id: string }).client_id;
    const q = new URLSearchParams({ client_id: clientId, redirect_uri: REDIRECT, response_type: "code", scope: "tools.read", code_challenge: challenge, code_challenge_method: "S256", resource: RESOURCE });
    const auth = await browser.get(`/auth?${q}`);
    const login = new URL(auth.headers.get("location")!, issuer).pathname;
    await browser.get(login);
    const resumed = await browser.post(`${login}/login`);
    const back = await browser.get(resumed.headers.get("location")!);
    const html = await (await browser.get(new URL(back.headers.get("location")!, issuer).pathname)).text();
    expect(html).toContain('href="/connections?project=maple"');
  });
});

describe("businesses revoke from the console (D-4)", () => {
  const del = (consentId: string, token = CONSOLE_TOKEN) =>
    fetch(`${issuer}/internal/projects/${PROJECT_ID}/consents/${consentId}`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } });

  it("revokes with revoked_by = business, records an admin event, and ends refresh", async () => {
    const c = await connect();
    expect((await del(c.consentId, OUTSIDER_TOKEN)).status).toBe(404);
    expect((await del(c.consentId)).status).toBe(204);
    expect(store.consents.find((x) => x.id === c.consentId)).toMatchObject({ status: "revoked", revokedBy: "business" });
    expect(store.adminEvents.at(-1)).toMatchObject({ projectId: PROJECT_ID, actorUserId: "owner-1", action: "consent.revoked" });
    expect((await refresh(c.clientId, c.refreshToken)).error).toBe("invalid_grant");
    expect((await del(c.consentId)).status).toBe(404);
  });
});

describe("clients revoke at /token/revocation (D-4)", () => {
  it("revoking the refresh token revokes the consent", async () => {
    const c = await connect();
    const res = await tokenPost("/token/revocation", { token: c.refreshToken, token_type_hint: "refresh_token", client_id: c.clientId });
    expect(res.status).toBe(200);
    for (let i = 0; i < 20 && store.consents.find((x) => x.id === c.consentId)!.status === "active"; i++) await new Promise((r) => setTimeout(r, 10));
    expect(store.consents.find((x) => x.id === c.consentId)).toMatchObject({ status: "revoked", revokedBy: "client" });
    expect((await refresh(c.clientId, c.refreshToken)).error).toBe("invalid_grant");
  });
});
