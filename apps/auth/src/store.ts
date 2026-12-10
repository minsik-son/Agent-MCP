/**
 * Database access for apps/auth. It uses the service role key, which bypasses
 * RLS, so every query is scoped explicitly.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { AdapterPayload } from "oidc-provider";
import { MemoryPayloadStore, type PayloadStore, type StoredPayload } from "./adapter.ts";
import type { Config } from "./config.ts";

export interface AuthProject {
  id: string;
  slug: string;
  name: string;
}

export interface ClientSighting {
  clientId: string;
  kind: "cimd" | "dcr";
  clientName: string | null;
  redirectUris: string[];
}

export interface AuthStore {
  payloads: PayloadStore;
  /** Projects that can be connected to (not suspended or deleted). */
  findProject(slug: string): Promise<AuthProject | null>;
  /** Keeps the global oauth_clients list current for the console. */
  recordClient(sighting: ClientSighting): Promise<void>;
}

const redirectHosts = (uris: string[]) => [
  ...new Set(
    uris.flatMap((u) => {
      try {
        return [new URL(u).host];
      } catch {
        return [];
      }
    }),
  ),
];

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
const ms = (v: string | null) => (v === null ? null : Date.parse(v));

interface PayloadRow {
  payload: AdapterPayload;
  grant_id: string | null;
  user_code: string | null;
  uid: string | null;
  expires_at: string | null;
  consumed_at: string | null;
}

const fromRow = (r: PayloadRow): StoredPayload => ({
  payload: r.payload,
  grantId: r.grant_id,
  userCode: r.user_code,
  uid: r.uid,
  expiresAt: ms(r.expires_at),
  consumedAt: ms(r.consumed_at),
});

const COLUMNS = "payload, grant_id, user_code, uid, expires_at, consumed_at";

class SupabasePayloadStore implements PayloadStore {
  private readonly db: SupabaseClient;
  constructor(db: SupabaseClient) {
    this.db = db;
  }
  async get(kind: string, key: string) {
    const { data, error } = await this.db.from("oidc_payloads").select(COLUMNS).eq("kind", kind).eq("id", key).maybeSingle();
    if (error) throw error;
    return data ? fromRow(data as PayloadRow) : null;
  }
  async getBy(kind: string, column: "uid" | "userCode", key: string) {
    const { data, error } = await this.db
      .from("oidc_payloads")
      .select(COLUMNS)
      .eq("kind", kind)
      .eq(column === "uid" ? "uid" : "user_code", key)
      .gt("expires_at", new Date().toISOString())
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return data ? fromRow(data as PayloadRow) : null;
  }
  async set(kind: string, key: string, v: StoredPayload) {
    const { error } = await this.db.from("oidc_payloads").upsert({
      kind,
      id: key,
      payload: v.payload,
      grant_id: v.grantId,
      user_code: v.userCode,
      uid: v.uid,
      expires_at: iso(v.expiresAt),
      consumed_at: iso(v.consumedAt),
    });
    if (error) throw error;
  }
  async consume(kind: string, key: string, at: number) {
    const { error } = await this.db.from("oidc_payloads").update({ consumed_at: iso(at) }).eq("kind", kind).eq("id", key);
    if (error) throw error;
  }
  async delete(kind: string, key: string) {
    const { error } = await this.db.from("oidc_payloads").delete().eq("kind", kind).eq("id", key);
    if (error) throw error;
  }
  async deleteByGrant(grantId: string) {
    const { error } = await this.db.from("oidc_payloads").delete().eq("grant_id", grantId);
    if (error) throw error;
  }
}

export class SupabaseAuthStore implements AuthStore {
  readonly payloads: PayloadStore;
  private readonly db: SupabaseClient;

  constructor(db: SupabaseClient) {
    this.db = db;
    this.payloads = new SupabasePayloadStore(db);
  }

  async findProject(slug: string) {
    const { data, error } = await this.db
      .from("projects")
      .select("id, slug, name")
      .eq("slug", slug)
      .in("status", ["draft", "ready"])
      .maybeSingle();
    if (error) throw error;
    return data ? { id: data.id as string, slug: data.slug as string, name: data.name as string } : null;
  }

  async recordClient(s: ClientSighting) {
    const { error } = await this.db.from("oauth_clients").upsert(
      {
        client_id: s.clientId,
        kind: s.kind,
        client_name: s.clientName,
        redirect_hosts: redirectHosts(s.redirectUris),
        last_seen_at: new Date().toISOString(),
      },
      { onConflict: "client_id" },
    );
    if (error) throw error;
  }
}

export class InMemoryAuthStore implements AuthStore {
  readonly payloads = new MemoryPayloadStore();
  readonly clients = new Map<string, ClientSighting>();
  private readonly projects: AuthProject[];

  constructor(projects: AuthProject[] = [{ id: "demo", slug: "demo", name: "Demo project" }]) {
    this.projects = projects;
  }
  async findProject(slug: string) {
    return this.projects.find((p) => p.slug === slug) ?? null;
  }
  async recordClient(s: ClientSighting) {
    this.clients.set(s.clientId, s);
  }
}

export function createStore(config: Config): AuthStore {
  if (config.SUPABASE_URL && config.SUPABASE_SERVICE_ROLE_KEY) {
    return new SupabaseAuthStore(
      createClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false },
      }),
    );
  }
  console.warn("[auth] Supabase is not configured; using in-memory storage (data is lost on restart).");
  return new InMemoryAuthStore();
}
