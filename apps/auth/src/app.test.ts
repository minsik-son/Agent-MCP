import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, type AppConfig } from "./app.ts";
import { Envelope } from "./crypto/envelope.ts";
import { InMemoryAuthStore } from "./store.ts";
import { defaultConsentForm, TEST_TOOLS } from "./testing.ts";

const GATEWAY = "https://gateway.example";
const RESOURCE = `${GATEWAY}/mcp/demo`;
const REDIRECT = "http://127.0.0.1:9999/callback";

let server: Server;
let issuer: string;
const store = new InMemoryAuthStore([{ id: "p1", slug: "demo", name: "Demo Shop" }]);
store.tools.set("p1", TEST_TOOLS);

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
    DCR_PER_IP_PER_HOUR: 5,
  };
  const { app } = createApp(config, store, new Envelope(new Map([[1, Buffer.alloc(32, 1)]]), 1));
  server.on("request", app);
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

/** A tiny browser: keeps cookies and follows nothing on its own. */
class Browser {
  private cookies = new Map<string, string>();
  async request(url: string, init: RequestInit = {}) {
    const res = await fetch(new URL(url, issuer), {
      ...init,
      redirect: "manual",
      headers: { ...(init.headers as Record<string, string>), cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ") },
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair!.indexOf("=");
      this.cookies.set(pair!.slice(0, i), pair!.slice(i + 1));
    }
    return res;
  }
  post(url: string, body = "") {
    return this.request(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
  }
}

const b64url = (b: Buffer) => b.toString("base64url");
const decodeJwt = (jwt: string) => JSON.parse(Buffer.from(jwt.split(".")[1]!, "base64url").toString("utf8"));

async function register(extra: Record<string, unknown> = {}) {
  const res = await fetch(`${issuer}/reg`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Test Agent",
      application_type: "native",
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      ...extra,
    }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, string> };
}

function authorizeUrl(clientId: string, challenge: string, params: Record<string, string> = { resource: RESOURCE }) {
  const q = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT,
    response_type: "code",
    scope: "tools.read",
    state: "s1",
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...params,
  });
  return `/auth?${q}`;
}

/** Runs login + consent and returns the authorization code. */
async function authorize(clientId: string) {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const browser = new Browser();
  let res = await browser.request(authorizeUrl(clientId, challenge));
  for (let i = 0; i < 8 && res.status >= 300 && res.status < 400; i++) {
    const location = res.headers.get("location")!;
    if (location.startsWith(REDIRECT)) {
      return { verifier, callback: new URL(location) };
    }
    if (/^\/interaction\/[^/]+$/.test(new URL(location, issuer).pathname)) {
      const page = await browser.request(location);
      const html = await page.text();
      const action = html.includes("/login") ? "login" : "confirm";
      res = await browser.post(`${new URL(location, issuer).pathname}/${action}`, action === "confirm" ? defaultConsentForm(html) : "");
    } else {
      res = await browser.request(location);
    }
  }
  throw new Error(`flow did not finish: ${res.status} ${await res.text()}`);
}

/** Login + consent + code exchange; returns the token response. */
async function freshTokens(clientId: string) {
  const { verifier, callback } = await authorize(clientId);
  const res = await token({ grant_type: "authorization_code", code: callback.searchParams.get("code")!, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier });
  expect(res.status).toBe(200);
  return res.body;
}

async function token(params: Record<string, string>) {
  const res = await fetch(`${issuer}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  return { status: res.status, body: (await res.json()) as Record<string, string> };
}

describe("metadata (ADR-3)", () => {
  it.each(["/.well-known/oauth-authorization-server", "/.well-known/openid-configuration"])("%s has every required value", async (path) => {
    const res = await fetch(`${issuer}${path}`);
    expect(res.status).toBe(200);
    const m = (await res.json()) as Record<string, unknown>;
    expect(m.issuer).toBe(issuer);
    expect(m.client_id_metadata_document_supported).toBe(true);
    expect(m.token_endpoint_auth_methods_supported).toContain("none");
    expect(m.code_challenge_methods_supported).toEqual(["S256"]);
    expect(m.authorization_response_iss_parameter_supported).toBe(true);
    expect(m.registration_endpoint).toBe(`${issuer}/reg`);
    expect(m.revocation_endpoint).toBe(`${issuer}/token/revocation`);
  });
});

describe("authorization code flow with PKCE", () => {
  let clientId: string;
  let refreshToken: string;

  beforeAll(async () => {
    const reg = await register();
    expect(reg.status).toBe(201);
    clientId = reg.body.client_id!;
  });

  it("runs end to end with the development login and issues a JWT for the MCP URL", async () => {
    const { verifier, callback } = await authorize(clientId);
    expect(callback.searchParams.get("state")).toBe("s1");
    expect(callback.searchParams.get("iss")).toBe(issuer);
    const code = callback.searchParams.get("code")!;

    const res = await token({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier });
    expect(res.status).toBe(200);
    expect(res.body.token_type).toBe("Bearer");
    const claims = decodeJwt(res.body.access_token!);
    // sub is the end_users id created for the development subject, not the business's own id.
    expect(claims).toMatchObject({ iss: issuer, aud: RESOURCE, sub: store.endUsers.get("p1/dev-user"), client_id: clientId, scope: "tools.read" });
    // ADR-4: the token names the consent the user just gave.
    const consent = store.consents.find((c) => c.id === claims.consent_id)!;
    expect(consent).toMatchObject({ status: "active", projectId: "p1", clientId, scopes: ["tools.read"] });
    expect(claims.exp - claims.iat).toBe(900);
    expect(res.body.refresh_token).toBeTruthy();
    refreshToken = res.body.refresh_token!;
  });

  it("accepts an authorization code once; replaying it revokes what it issued", async () => {
    const { verifier, callback } = await authorize(clientId);
    const params = { grant_type: "authorization_code", code: callback.searchParams.get("code")!, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier };
    const first = await token(params);
    expect(first.status).toBe(200);
    const again = await token(params);
    expect(again.body.error).toBe("invalid_grant");
    const refresh = await token({ grant_type: "refresh_token", refresh_token: first.body.refresh_token!, client_id: clientId });
    expect(refresh.body.error).toBe("invalid_grant");
  });

  it("refuses a wrong code_verifier", async () => {
    const { callback } = await authorize(clientId);
    const res = await token({
      grant_type: "authorization_code",
      code: callback.searchParams.get("code")!,
      redirect_uri: REDIRECT,
      client_id: clientId,
      code_verifier: b64url(randomBytes(32)),
    });
    expect(res.body.error).toBe("invalid_grant");
  });

  it("stores only hashes: a stored key does not work as a token", async () => {
    refreshToken = (await freshTokens(clientId)).refresh_token!;
    const rows = [...store.payloads.rows];
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain(refreshToken);
    const storedKey = rows.find(([k]) => k.startsWith("RefreshToken:"))![0].split(":")[1]!;
    const res = await token({ grant_type: "refresh_token", refresh_token: storedKey, client_id: clientId });
    expect(res.body.error).toBe("invalid_grant");
  });

  it("rotates refresh tokens and revokes the grant when an old one is reused", async () => {
    refreshToken = (await freshTokens(clientId)).refresh_token!;
    const first = await token({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId });
    expect(first.status).toBe(200);
    const rotated = first.body.refresh_token!;
    expect(rotated).not.toBe(refreshToken);
    expect(decodeJwt(first.body.access_token!).aud).toBe(RESOURCE);

    const reuse = await token({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId });
    expect(reuse.body.error).toBe("invalid_grant");

    // Reuse means theft: the whole grant is gone, including the newest token.
    const after = await token({ grant_type: "refresh_token", refresh_token: rotated, client_id: clientId });
    expect(after.body.error).toBe("invalid_grant");
  });
});

describe("resource indicators", () => {
  it("rejects an authorization request without resource as invalid_target", async () => {
    const { body } = await register();
    const res = await new Browser().request(authorizeUrl(body.client_id!, "x".repeat(43), {}));
    const location = new URL(res.headers.get("location")!);
    expect(location.origin + location.pathname).toBe(REDIRECT);
    expect(location.searchParams.get("error")).toBe("invalid_target");
  });

  it.each([`${GATEWAY}/mcp/unknown`, "https://elsewhere.example/mcp/demo", `${GATEWAY}/mcp/demo/extra`])(
    "rejects %s as invalid_target",
    async (resource) => {
      const { body } = await register();
      const res = await new Browser().request(authorizeUrl(body.client_id!, "x".repeat(43), { resource }));
      expect(new URL(res.headers.get("location")!).searchParams.get("error")).toBe("invalid_target");
    },
  );
});

describe("client ID metadata documents", () => {
  it.each(["https://127.0.0.1/client.json", "https://10.0.0.8/client.json", "https://[::1]/client.json"])(
    "refuses a document URL on a private address: %s",
    async (clientId) => {
      const res = await new Browser().request(authorizeUrl(clientId, "x".repeat(43)));
      expect(res.status).toBe(400);
      expect(await res.text()).toContain("invalid_client");
    },
  );
});

describe("dynamic client registration", () => {
  it("is rate limited per IP", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) statuses.push((await register()).status);
    expect(statuses).toContain(429);
  });
});
