/** The demo shop on its own: sign-in, redirects, the API's per-customer checks. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDemoApp } from "./app.ts";
import { loadConfig } from "./config.ts";

const GATEWAY = "https://gateway.test";
let server: Server;
let base: string;
let sign: (sub: string, opts?: { aud?: string; jti?: string }) => Promise<string>;

beforeAll(async () => {
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: "g1", alg: "ES256" }] });
  server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  sign = (sub, opts = {}) => {
    const jwt = new SignJWT({ client_id: "c", project: "maple", tool: "t", consent_id: "x" })
      .setProtectedHeader({ alg: "ES256", kid: "g1", typ: "agent-gate+jwt" })
      .setIssuer(GATEWAY)
      .setAudience(opts.aud ?? base)
      .setSubject(sub)
      .setIssuedAt()
      .setExpirationTime("60s");
    return (opts.jti ? jwt.setJti(opts.jti) : jwt.setJti(crypto.randomUUID())).sign(privateKey);
  };
  const config = loadConfig({ DEMO_PUBLIC_URL: base, GATEWAY_ISSUER: GATEWAY, AUTH_ISSUER: "https://auth.test" });
  server.on("request", createDemoApp(config, { gatewayJwks: jwks, handoff: null }));
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

const api = async (path: string, sub: string, init: RequestInit = {}) =>
  fetch(`${base}/api${path}`, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${await sign(sub)}` } });

describe("sign-in", () => {
  it("rejects a wrong password and never redirects off-site", async () => {
    const post = (body: Record<string, string>) =>
      fetch(`${base}/login`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString() });
    expect((await post({ email: "avery.chen@example.com", password: "wrong" })).status).toBe(401);
    for (const next of ["//evil.example/", "https://evil.example/", "/\\evil.example"]) {
      const res = await post({ email: "avery.chen@example.com", password: "maple-avery", next });
      expect(res.headers.get("location")).toBe("/");
    }
  });

  it("lets the sign-in form redirect on to Agent Gate's handoff callback (CSP form-action)", async () => {
    const csp = (await fetch(`${base}/login`)).headers.get("content-security-policy") ?? "";
    expect(csp).toContain("form-action 'self' https://auth.test;");
  });

  it("answers the connect URL without a handoff key with 503", async () => {
    expect((await fetch(`${base}/agent-gate/connect?ag_request=${"b".repeat(43)}`)).status).toBe(503);
    expect((await fetch(`${base}/agent-gate/connect?ag_request=x`)).status).toBe(400);
  });
});

describe("API (ADR-2)", () => {
  it("rejects an assertion for another audience or a replayed one", async () => {
    const wrongAud = await sign("cus_1001", { aud: "https://other.example" });
    expect((await fetch(`${base}/api/me`, { headers: { authorization: `Bearer ${wrongAud}` } })).status).toBe(401);
    const once = await sign("cus_1001", { jti: "same-jti" });
    expect((await fetch(`${base}/api/me`, { headers: { authorization: `Bearer ${once}` } })).status).toBe(200);
    const replay = await fetch(`${base}/api/me`, { headers: { authorization: `Bearer ${once}` } });
    expect(replay.status).toBe(401);
    expect(await replay.json()).toMatchObject({ reason: "replayed" });
    expect((await api("/me", "cus_9999")).status).toBe(401);
  });

  it("accepts the assertion in the Agent-Gate-Assertion header too", async () => {
    const res = await fetch(`${base}/api/me`, { headers: { "agent-gate-assertion": await sign("cus_1002") } });
    expect(await res.json()).toMatchObject({ id: "cus_1002", name: "Jordan Tremblay" });
  });

  it("cancels once per Idempotency-Key and only the customer's own processing orders", async () => {
    const cancel = (sub: string, id: string, key?: string) =>
      api(`/orders/${id}/cancel`, sub, {
        method: "POST",
        headers: { "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) },
        body: JSON.stringify({ reason: "test" }),
      });
    expect((await cancel("cus_1001", "ord_6001")).status).toBe(404);
    expect((await cancel("cus_1002", "ord_6002")).status).toBe(409);
    const first = await cancel("cus_1002", "ord_6001", "k1");
    expect(first.status).toBe(200);
    // The same key replays the first answer instead of failing as "already cancelled".
    const again = await cancel("cus_1002", "ord_6001", "k1");
    expect(again.status).toBe(200);
    expect((await cancel("cus_1002", "ord_6001", "k2")).status).toBe(409);
  });
});
