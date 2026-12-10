/**
 * oidc-provider storage adapter (ADR-3).
 *
 * Every id, uid and user code is stored as a SHA-256 hash and the raw `jti`
 * is removed from the stored payload, so the database never holds a value
 * that works as an authorization code, refresh token or session cookie. A
 * stolen row cannot be replayed at /token: looking it up hashes it again.
 */
import type { Adapter, AdapterConstructor, AdapterPayload } from "oidc-provider";
import { createSealer, sha256 } from "./hash.ts";

export interface StoredPayload {
  payload: AdapterPayload;
  grantId: string | null;
  userCode: string | null;
  uid: string | null;
  expiresAt: number | null; // epoch ms
  consumedAt: number | null;
}

/** Where payloads live: Postgres in production, memory in tests. Keys arrive already hashed. */
export interface PayloadStore {
  get(kind: string, key: string): Promise<StoredPayload | null>;
  getBy(kind: string, column: "uid" | "userCode", key: string): Promise<StoredPayload | null>;
  set(kind: string, key: string, value: StoredPayload): Promise<void>;
  consume(kind: string, key: string, at: number): Promise<void>;
  delete(kind: string, key: string): Promise<void>;
  deleteByGrant(grantId: string): Promise<void>;
}

function live(kind: string, row: StoredPayload | null, id: string): AdapterPayload | undefined {
  if (!row) return undefined;
  if (row.expiresAt !== null && row.expiresAt <= Date.now()) return undefined;
  const { sealedJti: _sealed, ...payload } = row.payload as AdapterPayload & { sealedJti?: string };
  return {
    ...payload,
    // The raw value was stripped before storage; the caller just proved it knows it.
    // Client payloads are metadata keyed by client_id and never carried a jti.
    ...(kind === "Client" ? {} : { jti: id }),
    ...(row.consumedAt !== null ? { consumed: Math.floor(row.consumedAt / 1000) } : {}),
  } as AdapterPayload;
}

/**
 * A Session is also looked up by its interaction uid, and that path must give
 * back the session id (its jti). For sessions only, the id is kept sealed
 * with a server secret that is not in the database.
 */
export function createAdapterClass(store: PayloadStore, secret: string): AdapterConstructor {
  const sealer = createSealer(secret);
  return class HashedAdapter implements Adapter {
    readonly name: string;

    constructor(name: string) {
      this.name = name;
    }

    async upsert(id: string, payload: AdapterPayload, expiresIn?: number) {
      const { jti: _jti, ...rest } = payload as AdapterPayload & { jti?: string };
      const stored: Record<string, unknown> = rest;
      if (this.name === "Session") stored.sealedJti = sealer.seal(id);
      await store.set(this.name, sha256(id), {
        payload: stored as AdapterPayload,
        grantId: typeof payload.grantId === "string" ? payload.grantId : null,
        userCode: typeof payload.userCode === "string" ? sha256(payload.userCode) : null,
        uid: typeof payload.uid === "string" ? sha256(payload.uid) : null,
        expiresAt: expiresIn ? Date.now() + expiresIn * 1000 : null,
        consumedAt: null,
      });
    }

    async find(id: string) {
      return live(this.name, await store.get(this.name, sha256(id)), id);
    }

    async findByUid(uid: string) {
      const row = await store.getBy(this.name, "uid", sha256(uid));
      if (!row) return undefined;
      const { sealedJti, ...payload } = row.payload as AdapterPayload & { sealedJti?: string };
      if (typeof sealedJti !== "string") return undefined;
      return live(this.name, { ...row, payload: payload as AdapterPayload }, sealer.open(sealedJti));
    }

    async findByUserCode(userCode: string) {
      // Device flow is off; kept for the interface.
      const row = await store.getBy(this.name, "userCode", sha256(userCode));
      return row ? ({ ...row.payload, userCode } as AdapterPayload) : undefined;
    }

    async consume(id: string) {
      await store.consume(this.name, sha256(id), Date.now());
    }

    async destroy(id: string) {
      await store.delete(this.name, sha256(id));
    }

    async revokeByGrantId(grantId: string) {
      await store.deleteByGrant(grantId);
    }
  };
}

export class MemoryPayloadStore implements PayloadStore {
  readonly rows = new Map<string, StoredPayload>();
  private k = (kind: string, key: string) => `${kind}:${key}`;

  async get(kind: string, key: string) {
    return this.rows.get(this.k(kind, key)) ?? null;
  }
  async getBy(kind: string, column: "uid" | "userCode", key: string) {
    for (const [k, row] of this.rows) {
      if (k.startsWith(`${kind}:`) && row[column] === key && (row.expiresAt === null || row.expiresAt > Date.now())) return row;
    }
    return null;
  }
  async set(kind: string, key: string, value: StoredPayload) {
    this.rows.set(this.k(kind, key), value);
  }
  async consume(kind: string, key: string, at: number) {
    const row = this.rows.get(this.k(kind, key));
    if (row) row.consumedAt = at;
  }
  async delete(kind: string, key: string) {
    this.rows.delete(this.k(kind, key));
  }
  async deleteByGrant(grantId: string) {
    for (const [k, row] of this.rows) if (row.grantId === grantId) this.rows.delete(k);
  }
}
