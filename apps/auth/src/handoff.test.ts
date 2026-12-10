import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, type AppConfig } from "./app.ts";
import { Envelope } from "./crypto/envelope.ts";
import { InMemoryAuthStore } from "./store.ts";
import { Browser, pkce } from "./testing.ts";

const GATEWAY = "https://gateway.example";
const PROJECT_ID = "6f9f6a1e-0000-4000-8000-000000000001";
const OTHER_PROJECT_ID = "6f9f6a1e-0000-4000-8000-000000000002";
const RESOURCE = `${GATEWAY}/mcp/maple`;
const REDIRECT = "http://127.0.0.1:9999/callback";
const CONNECT_URL = "https://shop.example/agent-gate/connect";
const CONSOLE_TOKEN = "console-user-token";

let server: Server;
const envelope = new Envelope(new Map([[1, Buffer.alloc(32, 9)]]), 1);
let issuer: string;
let secret: string;
let clientId: string;
const store = new InMemoryAuthStore([
  { id: PROJECT_ID, slug: "maple", name: "Maple Shop" },
  { id: OTHER_PROJECT_ID, slug: "other", name: "Other Shop" },
]);
store.consoleTokens.set(CONSOLE_TOKEN, "owner-1");
store.members.set("owner-1", new Set([PROJECT_ID]));

const internal = (path: string, init: RequestInit = {}, token = CONSOLE_TOKEN) =>
  fetch(`${issuer}/internal/projects/${path}`, {
    ...init,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...(init.headers as Record<string, string>) },
  });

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
    DEV_LOGIN_STUB: false,
    ALLOW_PRIVATE_FETCH: false,
    DCR_PER_IP_PER_HOUR: 100,
  };
  server.on("request", createApp(config, store, envelope).app);

  // The business sets up its sign-in connection from the console.
  const put = await internal(`${PROJECT_ID}/identity-connector`, {
    method: "PUT",
    body: JSON.stringify({ kind: "signed_handoff", connect_url: CONNECT_URL, handoff_alg: "HS256" }),
  });
  expect(put.status).toBe(200);
  const created = await internal(`${PROJECT_ID}/handoff-secret`, { method: "POST" });
  expect(created.status).toBe(201);
  secret = ((await created.json()) as { secret: string }).secret;

  const reg = await fetch(`${issuer}/reg`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ application_type: "native", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }),
  });
  clientId = ((await reg.json()) as { client_id: string }).client_id;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

/** Starts an authorization request and returns the browser plus the ag_request we were sent off with. */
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
  const connect = new URL(interaction.headers.get("location")!);
  expect(connect.origin + connect.pathname).toBe(CONNECT_URL);
  const uid = new URL(auth.headers.get("location")!, issuer).pathname.split("/").pop()!;
  return { browser, uid, agRequest: connect.searchParams.get("ag_request")! };
}

/** What the business's handoff route does: sign a short JWT for its logged-in user. */
function sign(agRequest: string, overrides: { sub?: string; aud?: string; iss?: string; iat?: number; exp?: number; jti?: string; key?: string } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const jwt = new SignJWT({ ag_request: agRequest })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(overrides.iss ?? "maple")
    .setAudience(overrides.aud ?? issuer)
    .setSubject(overrides.sub ?? "customer-42")
    .setIssuedAt(overrides.iat ?? now)
    .setExpirationTime(overrides.exp ?? now + 60)
    .setJti(overrides.jti ?? crypto.randomUUID());
  return jwt.sign(new TextEncoder().encode(overrides.key ?? secret));
}

/** Follows the callback and returns where the browser ends up (consent page HTML, or failure). */
async function callback(browser: Browser, token: string) {
  const first = await browser.get(`/handoff/callback?token=${encodeURIComponent(token)}`);
  if (first.status !== 303) return { status: first.status, html: await first.text() };
  const second = await browser.get(first.headers.get("location")!);
  if (second.status !== 303) return { status: second.status, html: await second.text() };
  const resumed = await browser.get(second.headers.get("location")!);
  const consent = await browser.get(resumed.headers.get("location")!);
  return { status: consent.status, html: await consent.text() };
}

describe("signed handoff (ADR-1)", () => {
  it("sends the browser to the business and lands on consent with a valid token", async () => {
    const { browser, agRequest } = await startLogin();
    expect(agRequest).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 random bytes
    const result = await callback(browser, await sign(agRequest));
    expect(result.status).toBe(200);
    expect(result.html).toContain("on your behalf");
    expect(result.html).toContain("Maple Shop");
    expect(store.endUsers.has(`${PROJECT_ID}/customer-42`)).toBe(true);
  });

  it("rejects a bad signature", async () => {
    const { browser, agRequest } = await startLogin();
    const result = await callback(browser, await sign(agRequest, { key: "not-the-secret-not-the-secret-123" }));
    expect(result.status).toBe(400);
    expect(result.html).toContain("could not be verified");
  });

  it("rejects a token for another audience", async () => {
    const { browser, agRequest } = await startLogin();
    const result = await callback(browser, await sign(agRequest, { aud: "https://someone-else.example" }));
    expect(result.status).toBe(400);
  });

  it("rejects a token issued for another project", async () => {
    const { browser, agRequest } = await startLogin();
    expect((await callback(browser, await sign(agRequest, { iss: "other" }))).status).toBe(400);
  });

  it("rejects an expired token and one that lives longer than 60 seconds", async () => {
    const now = Math.floor(Date.now() / 1000);
    const a = await startLogin();
    const expired = await callback(a.browser, await sign(a.agRequest, { iat: now - 120, exp: now - 60 }));
    expect(expired.status).toBe(400);
    expect(expired.html).toContain("expired");

    const b = await startLogin();
    expect((await callback(b.browser, await sign(b.agRequest, { exp: now + 600 }))).status).toBe(400);
  });

  it("rejects a reused jti", async () => {
    const jti = "same-jti";
    const a = await startLogin();
    expect((await callback(a.browser, await sign(a.agRequest, { jti }))).status).toBe(200);
    const b = await startLogin();
    const replay = await callback(b.browser, await sign(b.agRequest, { jti }));
    expect(replay.status).toBe(400);
    expect(replay.html).toContain("already used");
  });

  it("rejects an ag_request that is not this browser's (login CSRF)", async () => {
    // The attacker starts a login in their own browser and signs a token for their own account…
    const attacker = await startLogin();
    const token = await sign(attacker.agRequest, { sub: "attacker" });
    // …then plants it in the victim's browser, which never started that request.
    const victim = new Browser(issuer);
    const result = await callback(victim, token);
    expect(result.status).toBe(400);
    expect(result.html).toContain("same browser");
    expect(store.endUsers.has(`${PROJECT_ID}/attacker`)).toBe(false);
  });

  it("rejects an ag_request from a different login in the same browser", async () => {
    const browser = new Browser(issuer);
    const first = await startLogin(browser);
    const second = await startLogin(browser);
    // A token minted for the first request cannot finish the second one.
    const token = await sign(first.agRequest);
    const landing = await browser.get(`/interaction/${second.uid}/handoff?token=${encodeURIComponent(token)}`);
    expect(landing.status).toBe(400);
    expect(await landing.text()).toContain("not for this request");
  });

  it("rejects an empty or overlong sub", async () => {
    const a = await startLogin();
    expect((await callback(a.browser, await sign(a.agRequest, { sub: "" }))).status).toBe(400);
    const b = await startLogin();
    expect((await callback(b.browser, await sign(b.agRequest, { sub: "x".repeat(256) }))).status).toBe(400);
  });

  it("rejects an unknown or garbage callback token", async () => {
    const res = await new Browser(issuer).get("/handoff/callback?token=not-a-jwt");
    expect(res.status).toBe(400);
  });
});

describe("console internal API (ADR-2)", () => {
  it("requires a console user who belongs to the project", async () => {
    expect((await internal(`${PROJECT_ID}/handoff-secret`, { method: "POST" }, "wrong-token")).status).toBe(401);
    expect((await internal(`${OTHER_PROJECT_ID}/handoff-secret`, { method: "POST" })).status).toBe(404);
    expect((await internal(`not-a-uuid/handoff-secret`, { method: "POST" })).status).toBe(404);
  });

  it("validates the connector settings", async () => {
    const bad = await internal(`${PROJECT_ID}/identity-connector`, {
      method: "PUT",
      body: JSON.stringify({ kind: "signed_handoff", connect_url: CONNECT_URL, handoff_alg: "ES256" }),
    });
    expect(bad.status).toBe(400);
  });

  it("stores the upstream API key header sealed and sets the mode (ADR-2)", async () => {
    const put = (body: unknown) => internal(`${PROJECT_ID}/upstream-auth`, { method: "PUT", body: JSON.stringify(body) });
    expect((await put({ mode: "assertion_header", header_name: "Host", header_value: "x" })).status).toBe(400);
    expect((await put({ mode: "assertion_header", header_name: "agent-gate-assertion", header_value: "x" })).status).toBe(400);
    expect((await put({ mode: "assertion_header", header_value: "x" })).status).toBe(400);

    expect((await put({ mode: "assertion_header", header_name: "X-Api-Key", header_value: "sk_live_999" })).status).toBe(200);
    expect(store.upstreamAuthModes.get(PROJECT_ID)).toBe("assertion_header");
    const sealed = store.secrets.get(`${PROJECT_ID}/upstream_header/x-api-key`)!;
    expect(sealed.ciphertext.toString("hex")).not.toContain(Buffer.from("sk_live_999").toString("hex"));
    // The gateway opens it with the same row identity.
    expect(envelope.open(sealed, { projectId: PROJECT_ID, kind: "upstream_header", name: "x-api-key" })).toBe("sk_live_999");

    // A new header replaces the old one; going back to bearer keeps it for later.
    expect((await put({ mode: "assertion_header", header_name: "authorization", header_value: "Bearer abc" })).status).toBe(200);
    expect([...store.secrets.keys()].filter((k) => k.includes("/upstream_header/"))).toEqual([`${PROJECT_ID}/upstream_header/authorization`]);
    expect((await put({ mode: "assertion_bearer" })).status).toBe(200);
    expect(store.upstreamAuthModes.get(PROJECT_ID)).toBe("assertion_bearer");
    expect(JSON.stringify(store.adminEvents)).not.toContain("sk_live_999");
  });

  it("shows the secret once and stores only ciphertext", async () => {
    const stored = store.secrets.get(`${PROJECT_ID}/handoff_hs256/`)!;
    expect(stored.ciphertext.includes(Buffer.from(secret))).toBe(false);
    expect(stored.ciphertext.toString("hex")).not.toContain(Buffer.from(secret).toString("hex"));
    expect(JSON.stringify(store.adminEvents)).not.toContain(secret);
    expect(store.adminEvents.map((e) => e.action)).toEqual(expect.arrayContaining(["identity.updated", "secret.created"]));
  });
});

describe("\"Your connections\" sign-in through the handoff (PR-15)", () => {
  async function startConnections(browser: Browser) {
    const res = await browser.get("/connections?project=maple");
    expect(res.status).toBe(303);
    const connect = new URL(res.headers.get("location")!);
    expect(connect.origin + connect.pathname).toBe(CONNECT_URL);
    return connect.searchParams.get("ag_request")!;
  }

  it("signs the user in with the business and shows their connections", async () => {
    const browser = new Browser(issuer);
    const agRequest = await startConnections(browser);
    const first = await browser.get(`/handoff/callback?token=${encodeURIComponent(await sign(agRequest, { sub: "customer-7" }))}`);
    expect(first.headers.get("location")).toMatch(/^\/connections\/handoff\/conn_/);
    const second = await browser.get(first.headers.get("location")!);
    expect(second.status).toBe(303);
    expect(second.headers.get("location")).toBe("/connections?project=maple");
    const list = await browser.get("/connections?project=maple");
    expect(list.status).toBe(200);
    expect(await list.text()).toContain("No AI assistant is connected to your account.");
    expect([...store.endUsers.keys()]).toContain(`${PROJECT_ID}/customer-7`);
  });

  it("refuses to finish in a different browser", async () => {
    const agRequest = await startConnections(new Browser(issuer));
    const other = new Browser(issuer);
    const first = await other.get(`/handoff/callback?token=${encodeURIComponent(await sign(agRequest))}`);
    const second = await other.get(first.headers.get("location")!);
    expect(second.status).toBe(400);
    expect(await second.text()).toContain("same browser");
  });

  it("keeps a session for one project only", async () => {
    const browser = new Browser(issuer);
    const agRequest = await startConnections(browser);
    const first = await browser.get(`/handoff/callback?token=${encodeURIComponent(await sign(agRequest))}`);
    await browser.get(first.headers.get("location")!);
    // The other project has no sign-in connection, so it cannot reuse this session.
    const other = await browser.get("/connections?project=other");
    expect(other.status).toBe(503);
  });
});
