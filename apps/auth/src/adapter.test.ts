import { describe, expect, it } from "vitest";
import type { AdapterPayload } from "oidc-provider";
import { createAdapterClass, MemoryPayloadStore } from "./adapter.ts";
import { sha256 } from "./hash.ts";

describe("hashed adapter", () => {
  const store = new MemoryPayloadStore();
  const Adapter = createAdapterClass(store, "server-secret");

  it("keys rows by hash and strips the raw id from the payload", async () => {
    const rt = new Adapter("RefreshToken");
    await rt.upsert("raw-token-value", { jti: "raw-token-value", grantId: "g1", kind: "RefreshToken" } as AdapterPayload, 60);
    expect([...store.rows.keys()]).toEqual([`RefreshToken:${sha256("raw-token-value")}`]);
    expect(JSON.stringify([...store.rows.values()])).not.toContain("raw-token-value");
    expect(await rt.find("raw-token-value")).toMatchObject({ jti: "raw-token-value", grantId: "g1" });
    expect(await rt.find(sha256("raw-token-value"))).toBeUndefined();
  });

  it("marks consumption and revokes by grant", async () => {
    const rt = new Adapter("RefreshToken");
    await rt.consume("raw-token-value");
    expect((await rt.find("raw-token-value"))?.consumed).toBeTypeOf("number");
    await rt.revokeByGrantId("g1");
    expect(await rt.find("raw-token-value")).toBeUndefined();
  });

  it("finds a session by uid and gives back its id without storing it in clear", async () => {
    const sessions = new Adapter("Session");
    await sessions.upsert("session-cookie-value", { jti: "session-cookie-value", uid: "uid-1", accountId: "u" } as AdapterPayload, 60);
    expect(JSON.stringify([...store.rows.values()])).not.toContain("session-cookie-value");
    expect(await sessions.findByUid("uid-1")).toMatchObject({ jti: "session-cookie-value", uid: "uid-1", accountId: "u" });
    // A different server secret cannot open it.
    const Other = createAdapterClass(store, "other-secret");
    await expect(new Other("Session").findByUid("uid-1")).rejects.toThrow();
  });

  it("ignores expired rows", async () => {
    const codes = new Adapter("AuthorizationCode");
    await codes.upsert("c", { jti: "c" } as AdapterPayload, 60);
    store.rows.get(`AuthorizationCode:${sha256("c")}`)!.expiresAt = Date.now() - 1;
    expect(await codes.find("c")).toBeUndefined();
  });
});
