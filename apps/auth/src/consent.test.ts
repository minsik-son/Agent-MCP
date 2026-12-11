/** Consent screen and consent records (PR-10, ADR-4). */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, type AppConfig } from "./app.ts";
import { consentCsp } from "./interactions.ts";
import { pickLocale } from "./consent/i18n.ts";
import { Envelope } from "./crypto/envelope.ts";
import { InMemoryAuthStore } from "./store.ts";
import { Browser, defaultConsentForm, pkce, TEST_TOOLS } from "./testing.ts";

const GATEWAY = "https://gateway.example";
const RESOURCE = `${GATEWAY}/mcp/maple`;
const LOOPBACK = "http://127.0.0.1:9999/callback";
const WEB_REDIRECT = "https://agent.example/oauth/callback";
const [LIST_ORDERS, GET_PROFILE, CANCEL_ORDER] = TEST_TOOLS.map((t) => t.id) as [string, string, string];

let server: Server;
let issuer: string;
const store = new InMemoryAuthStore([{ id: "p1", slug: "maple", name: "Maple Shop" }]);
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
    DCR_PER_IP_PER_HOUR: 100,
  };
  server.on("request", createApp(config, store, new Envelope(new Map([[1, Buffer.alloc(32, 3)]]), 1)).app);
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

async function register(redirect = LOOPBACK, name = "Test Agent") {
  const res = await fetch(`${issuer}/reg`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: name,
      application_type: redirect === LOOPBACK ? "native" : "web",
      redirect_uris: [redirect],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}

interface ConsentPage {
  browser: Browser;
  uid: string;
  html: string;
  verifier: string;
  status: number;
}

/** Signs in with the development stub and stops on the consent screen. */
async function openConsent(clientId: string, opts: { scope?: string; redirect?: string; lang?: string; browser?: Browser } = {}): Promise<ConsentPage> {
  const browser = opts.browser ?? new Browser(issuer);
  const { verifier, challenge } = pkce();
  const q = new URLSearchParams({
    client_id: clientId,
    redirect_uri: opts.redirect ?? LOOPBACK,
    response_type: "code",
    scope: opts.scope ?? "tools.read",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: RESOURCE,
  });
  let res = await browser.get(`/auth?${q}`);
  for (let i = 0; i < 6; i++) {
    if (!res.headers.get("location")) throw new Error(`no redirect: ${res.status} ${(await res.text()).slice(-400)}`);
    const location = new URL(res.headers.get("location")!, issuer);
    if (/^\/interaction\/[^/]+$/.test(location.pathname)) {
      const page = opts.lang ? await browser.getWith(location.pathname, { "accept-language": opts.lang }) : await browser.get(location.pathname);
      const html = await page.text();
      if (html.includes("/login")) {
        res = await browser.post(`${location.pathname}/login`);
        continue;
      }
      return { browser, uid: location.pathname.split("/").pop()!, html, verifier, status: page.status };
    }
    res = await browser.get(location.toString());
  }
  throw new Error("never reached consent");
}

/** Submits the consent form; returns the authorization code (or the error page). */
async function submit(page: ConsentPage, form: string, redirect = LOOPBACK) {
  let res = await page.browser.post(`/interaction/${page.uid}/confirm`, form);
  if (res.status !== 303) return { status: res.status, html: await res.text() };
  for (let i = 0; i < 4; i++) {
    if (!res.headers.get("location")) return { status: res.status, html: await res.text() };
    const location = res.headers.get("location")!;
    if (location.startsWith(redirect)) return { status: 303, callback: new URL(location) };
    res = await page.browser.get(location);
  }
  throw new Error("consent did not finish");
}

async function exchange(clientId: string, page: ConsentPage, code: string, redirect = LOOPBACK) {
  const res = await fetch(`${issuer}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirect, client_id: clientId, code_verifier: page.verifier }),
  });
  return (await res.json()) as Record<string, string>;
}

const refresh = async (clientId: string, refreshToken: string) => {
  const res = await fetch(`${issuer}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId }),
  });
  return (await res.json()) as Record<string, string>;
};

const claims = (jwt: string) => JSON.parse(Buffer.from(jwt.split(".")[1]!, "base64url").toString("utf8")) as Record<string, unknown>;
const form = (tools: string[], days: number) => {
  const f = new URLSearchParams();
  for (const t of tools) f.append("tool", t);
  f.set("days", String(days));
  return f.toString();
};

describe("consent screen (ADR-4)", () => {
  it("shows read tools checked and write tools unchecked", async () => {
    const page = await openConsent(await register(), { scope: "tools.read tools.write" });
    expect(page.html).toContain("Test Agent wants to use Maple Shop on your behalf");
    expect(page.html).toContain(`value="${LIST_ORDERS}" checked`);
    expect(page.html).toContain(`value="${GET_PROFILE}" checked`);
    expect(page.html).toContain(`value="${CANCEL_ORDER}">`);
    expect(page.html).not.toContain(`value="${CANCEL_ORDER}" checked`);
    expect(page.html).toContain("masked before the app sees them");
  });

  it("does not offer write tools when the client only asked to read", async () => {
    const page = await openConsent(await register());
    expect(page.html).not.toContain(CANCEL_ORDER);
  });

  it("warns about loopback redirects only", async () => {
    const native = await openConsent(await register());
    expect(native.html).toContain("runs on your own computer");
    const web = await openConsent(await register(WEB_REDIRECT), { redirect: WEB_REDIRECT });
    expect(web.html).toContain("agent.example");
    expect(web.html).not.toContain("runs on your own computer");
  });

  it("renders in French for Accept-Language: fr", async () => {
    const page = await openConsent(await register(), { lang: "fr-CA,fr;q=0.9,en;q=0.5" });
    expect(page.html).toContain('<html lang="fr">');
    expect(page.html).toContain("veut utiliser Maple Shop en votre nom");
    expect(page.html).toContain("Autoriser");
    expect(pickLocale("en-CA,en;q=0.9,fr;q=0.8")).toBe("en");
    expect(pickLocale("de-DE,fr;q=0.5")).toBe("fr");
    expect(pickLocale(undefined)).toBe("en");
  });

  it("offers only durations within max_consent_days", async () => {
    store.maxConsentDays.set("p1", 30);
    try {
      const page = await openConsent(await register());
      expect(page.html).toContain('<option value="30" selected>');
      expect(page.html).not.toContain('value="90"');
      expect(page.html).not.toContain('value="365"');
    } finally {
      store.maxConsentDays.delete("p1");
    }
  });
});

describe("consent records (ADR-4, B-18)", () => {
  it("writes the consent, its tools and a granted event; the token names the consent", async () => {
    const clientId = await register();
    const page = await openConsent(clientId);
    const result = await submit(page, defaultConsentForm(page.html));
    expect(result.callback).toBeDefined();
    const tokens = await exchange(clientId, page, result.callback!.searchParams.get("code")!);
    const consentId = claims(tokens.access_token!).consent_id as string;
    // The gateway (PR-11) only accepts RFC 9068 access tokens signed with ES256.
    const header = JSON.parse(Buffer.from(tokens.access_token!.split(".")[0]!, "base64url").toString("utf8"));
    expect(header).toMatchObject({ typ: "at+jwt", alg: "ES256" });
    // …and fetches the keys from <issuer>/jwks by default.
    expect(((await (await fetch(`${issuer}/jwks`)).json()) as { keys: unknown[] }).keys.length).toBeGreaterThan(0);
    const consent = store.consents.find((c) => c.id === consentId)!;
    expect(consent).toMatchObject({ status: "active", clientId, scopes: ["tools.read"], locale: "en" });
    // 90 days by default.
    expect(Math.round((consent.expiresAt - Date.now()) / 86_400_000)).toBe(90);
    expect(store.consentTools.filter((t) => t.consentId === consentId).map((t) => t.toolId).sort()).toEqual([LIST_ORDERS, GET_PROFILE].sort());
    expect(store.consentEvents.filter((e) => e.consentId === consentId).map((e) => e.event)).toEqual(["granted"]);
    // Clients are recorded globally for the console.
    expect(store.clients.get(clientId)?.kind).toBe("dcr");
  });

  it("grants tools.write only when the user turns on a write tool", async () => {
    const clientId = await register();
    const page = await openConsent(clientId, { scope: "tools.read tools.write" });
    const result = await submit(page, form([LIST_ORDERS, CANCEL_ORDER], 30));
    if (!result.callback) throw new Error(`${result.status} ${result.html?.slice(-500)}`);
    const tokens = await exchange(clientId, page, result.callback!.searchParams.get("code")!);
    expect(claims(tokens.access_token!).scope).toBe("tools.read tools.write");
    const consent = store.consents.find((c) => c.id === claims(tokens.access_token!).consent_id)!;
    expect(consent.scopes).toEqual(["tools.read", "tools.write"]);

    const readOnly = await openConsent(clientId, { scope: "tools.read tools.write" });
    const ro = await submit(readOnly, defaultConsentForm(readOnly.html));
    if (!ro.callback) throw new Error(`${ro.status} ${ro.html?.slice(-700)}`);
    const roTokens = await exchange(clientId, readOnly, ro.callback!.searchParams.get("code")!);
    expect(claims(roTokens.access_token!).scope).toBe("tools.read");
  });

  it("rejects a duration above max_consent_days", async () => {
    store.maxConsentDays.set("p1", 30);
    try {
      const page = await openConsent(await register());
      const before = store.consents.length;
      const result = await submit(page, form([LIST_ORDERS], 90));
      expect(result.status).toBe(400);
      expect(result.html).toContain("Choose one of the listed time periods");
      expect(store.consents.length).toBe(before);
    } finally {
      store.maxConsentDays.delete("p1");
    }
  });

  it("rejects no tools, unknown tools, and write tools the client did not ask for", async () => {
    const clientId = await register();
    const before = store.consents.length;
    for (const tools of [[], ["00000000-0000-4000-8000-00000000dead"], [CANCEL_ORDER]]) {
      const page = await openConsent(clientId);
      const result = await submit(page, form(tools, 30));
      expect(result.status).toBe(400);
    }
    expect(store.consents.length).toBe(before);
  });

  it("keeps one active consent per user and client; the replaced one stops working", async () => {
    const clientId = await register();
    const first = await openConsent(clientId);
    const a = await submit(first, defaultConsentForm(first.html));
    const firstTokens = await exchange(clientId, first, a.callback!.searchParams.get("code")!);

    const second = await openConsent(clientId);
    const b = await submit(second, form([LIST_ORDERS], 30));
    const secondTokens = await exchange(clientId, second, b.callback!.searchParams.get("code")!);

    const mine = store.consents.filter((c) => c.clientId === clientId);
    expect(mine.map((c) => c.status)).toEqual(["superseded", "active"]);
    expect(store.consentEvents.filter((e) => e.consentId === mine[0]!.id).map((e) => e.event)).toEqual(["granted", "superseded"]);
    expect((await refresh(clientId, firstTokens.refresh_token!)).error).toBe("invalid_grant");
    expect((await refresh(clientId, secondTokens.refresh_token!)).access_token).toBeTruthy();
  });

  it("stops issuing access tokens once the consent is no longer active", async () => {
    const clientId = await register();
    const page = await openConsent(clientId);
    const result = await submit(page, defaultConsentForm(page.html));
    const tokens = await exchange(clientId, page, result.callback!.searchParams.get("code")!);
    const consent = store.consents.find((c) => c.id === claims(tokens.access_token!).consent_id)!;
    consent.status = "revoked";
    const res = await refresh(clientId, tokens.refresh_token!);
    expect(res.error).toBe("invalid_grant");
  });

  it("returns access_denied when the user denies", async () => {
    const page = await openConsent(await register());
    const res = await page.browser.post(`/interaction/${page.uid}/abort`);
    let location = res.headers.get("location")!;
    for (let i = 0; i < 3 && !location.startsWith(LOOPBACK); i++) location = (await page.browser.get(location)).headers.get("location")!;
    expect(new URL(location).searchParams.get("error")).toBe("access_denied");
  });
});

describe("consent page CSP", () => {
  it("allows the form to end at the client's redirect target and nowhere else", () => {
    expect(consentCsp("https://claude.ai/api/mcp/auth_callback")).toContain("form-action 'self' https://claude.ai;");
    expect(consentCsp("http://127.0.0.1:9999/callback")).toContain("form-action 'self' http://127.0.0.1:9999;");
    expect(consentCsp("cursor://anysphere.cursor-retrieval/oauth/callback")).toContain("form-action 'self' cursor:;");
    expect(consentCsp("not a url")).toContain("form-action 'self';");
    expect(consentCsp("javascript:alert(1)")).not.toContain("javascript");
  });

  it("is sent with the consent screen", async () => {
    const page = await openConsent(await register(WEB_REDIRECT), { redirect: WEB_REDIRECT });
    expect(page.status).toBe(200);
    const res = await page.browser.get(`/interaction/${page.uid}`);
    expect(res.headers.get("content-security-policy")).toContain("form-action 'self' https://agent.example;");
  });
});
