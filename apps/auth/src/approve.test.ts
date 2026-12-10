/** The end user's approval page for write calls (PR-21, ADR-8). */
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, type AppConfig } from "./app.ts";
import { Envelope } from "./crypto/envelope.ts";
import { InMemoryAuthStore, type PendingApproval } from "./store.ts";
import { Browser, TEST_TOOLS } from "./testing.ts";

const PROJECT_ID = "7b000000-0000-4000-8000-000000000001";
const envelope = new Envelope(new Map([[1, Buffer.alloc(32, 5)]]), 1);
const store = new InMemoryAuthStore([{ id: PROJECT_ID, slug: "birch", name: "Birch Shop" }]);
store.tools.set(PROJECT_ID, TEST_TOOLS);

let server: Server;
let issuer: string;
let endUserId: string;

beforeAll(async () => {
  server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config: AppConfig = {
    NODE_ENV: "test",
    AUTH_ISSUER: issuer,
    GATEWAY_PUBLIC_URL: "https://gateway.example",
    AUTH_JWKS: undefined,
    AUTH_COOKIE_KEYS: ["test-cookie-key"],
    DEV_LOGIN_STUB: true,
    ALLOW_PRIVATE_FETCH: false,
    DCR_PER_IP_PER_HOUR: 100,
  };
  server.on("request", createApp(config, store, envelope).app);
  // The development sign-in always signs in as "dev-user".
  endUserId = await store.upsertEndUser(PROJECT_ID, "dev-user");
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

/** A consent and a pending approval, as the gateway would leave them. */
function seed(opts: { owner?: string; args?: Record<string, unknown>; expiresAt?: number } = {}): PendingApproval {
  const owner = opts.owner ?? endUserId;
  const consentId = randomUUID();
  store.consents.push({
    id: consentId,
    projectId: PROJECT_ID,
    endUserId: owner,
    clientId: "https://agent.example/client.json",
    oidcGrantId: `grant-${consentId}`,
    scopes: ["tools.read", "tools.write"],
    status: "active",
    expiresAt: Date.now() + 86_400_000,
    locale: "en",
  });
  const id = randomUUID();
  const args = opts.args ?? { order_id: "A-100", reason: "<b>late</b>" };
  const approval: PendingApproval = {
    id,
    projectId: PROJECT_ID,
    projectSlug: "birch",
    projectName: "Birch Shop",
    consentId,
    endUserId: owner,
    toolName: "cancel_order",
    toolDescription: "Cancel an order",
    clientName: "Claude",
    status: "pending",
    expiresAt: opts.expiresAt ?? Date.now() + 600_000,
    used: false,
    sealedArgs: envelope.seal(JSON.stringify(args), { projectId: PROJECT_ID, kind: "approval_args", name: id }),
  };
  store.approvals.set(id, approval);
  return approval;
}

const path = (id: string) => `/connections/approve/${id}`;
const csrfOf = (html: string) => /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? "";

/** Opens the approval link in a fresh browser and signs in; returns to the approval page. */
async function openSignedIn(id: string) {
  const browser = new Browser(issuer);
  const start = await browser.get(path(id));
  const uid = /name="uid" value="([^"]+)"/.exec(await start.text())![1]!;
  const done = await browser.post("/connections/dev-login", new URLSearchParams({ uid }).toString());
  expect(done.headers.get("location")).toBe(path(id));
  const res = await browser.get(path(id));
  return { browser, res, html: await res.text() };
}

describe("approval page (ADR-8)", () => {
  it("signs the user in, shows the exact action, and records an approval once", async () => {
    const a = seed();
    const { browser, res, html } = await openSignedIn(a.id);
    expect(res.status).toBe(200);
    expect(html).toContain("Approve this action?");
    expect(html).toContain("Claude wants to do this with your Birch Shop account");
    expect(html).toContain("cancel_order");
    expect(html).toContain("A-100");
    // Arguments are shown escaped.
    expect(html).toContain("&lt;b&gt;late&lt;/b&gt;");
    expect(html).not.toContain("<b>late</b>");

    const post = await browser.post(path(a.id), new URLSearchParams({ csrf: csrfOf(html), decision: "approve" }).toString());
    expect(post.status).toBe(200);
    expect(await post.text()).toContain("Approved");
    const stored = store.approvals.get(a.id)!;
    expect(stored.status).toBe("approved");
    expect(stored.sealedArgs).toBeNull();

    // A second answer changes nothing.
    const again = await browser.post(path(a.id), new URLSearchParams({ csrf: csrfOf(html), decision: "deny" }).toString());
    expect(again.status).toBe(410);
    expect(store.approvals.get(a.id)!.status).toBe("approved");
    expect((await browser.get(path(a.id))).status).toBe(410);
  });

  it("records a denial", async () => {
    const a = seed();
    const { browser, html } = await openSignedIn(a.id);
    const post = await browser.post(path(a.id), new URLSearchParams({ csrf: csrfOf(html), decision: "deny" }).toString());
    expect(await post.text()).toContain("Nothing was done");
    expect(store.approvals.get(a.id)!.status).toBe("denied");
  });

  it("refuses another end user's approval, without showing its details", async () => {
    const theirs = seed({ owner: randomUUID(), args: { order_id: "SECRET-9" } });
    const browser = new Browser(issuer);
    const start = await browser.get(path(theirs.id));
    const uid = /name="uid" value="([^"]+)"/.exec(await start.text())![1]!;
    await browser.post("/connections/dev-login", new URLSearchParams({ uid }).toString());
    const res = await browser.get(path(theirs.id));
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain("SECRET-9");

    // Forging the form with this user's own CSRF token does not work either.
    const mine = seed();
    const csrf = csrfOf(await (await browser.get(path(mine.id))).text());
    const post = await browser.post(path(theirs.id), new URLSearchParams({ csrf, decision: "approve" }).toString());
    expect(post.status).toBe(403);
    expect(store.approvals.get(theirs.id)!.status).toBe("pending");
  });

  it("refuses a decision without a session or the CSRF token", async () => {
    const a = seed();
    const anon = await new Browser(issuer).post(path(a.id), new URLSearchParams({ decision: "approve" }).toString());
    expect(anon.status).toBe(403);
    const { browser } = await openSignedIn(a.id);
    const bad = await browser.post(path(a.id), new URLSearchParams({ csrf: "nope", decision: "approve" }).toString());
    expect(bad.status).toBe(403);
    expect(store.approvals.get(a.id)!.status).toBe("pending");
  });

  it("shows an expired request as closed and does not decide it", async () => {
    const a = seed({ expiresAt: Date.now() + 600_000 });
    const { browser, html } = await openSignedIn(a.id);
    store.approvals.get(a.id)!.expiresAt = Date.now() - 1;
    const page = await browser.get(path(a.id));
    expect(page.status).toBe(410);
    expect(await page.text()).toContain("expired");
    const post = await browser.post(path(a.id), new URLSearchParams({ csrf: csrfOf(html), decision: "approve" }).toString());
    expect(post.status).toBe(410);
    expect(store.approvals.get(a.id)!.status).toBe("pending");
  });

  it("does not decide once the connection was turned off", async () => {
    const a = seed();
    const { browser, html } = await openSignedIn(a.id);
    store.consents.find((c) => c.id === a.consentId)!.status = "revoked";
    const post = await browser.post(path(a.id), new URLSearchParams({ csrf: csrfOf(html), decision: "approve" }).toString());
    expect(post.status).toBe(410);
    expect(await post.text()).toContain("turned off");
    expect(store.approvals.get(a.id)!.status).toBe("pending");
  });

  it("answers an unknown or malformed id with 404", async () => {
    expect((await new Browser(issuer).get(path(randomUUID()))).status).toBe(404);
    expect((await new Browser(issuer).get(path("not-a-uuid"))).status).toBe(404);
  });

  it("speaks French when the browser asks for it", async () => {
    const a = seed();
    const { browser } = await openSignedIn(a.id);
    const res = await browser.getWith(path(a.id), { "accept-language": "fr-CA" });
    expect(await res.text()).toContain("Approuver cette action?");
  });
});
