/**
 * Database access for apps/auth. It uses the service role key, which bypasses
 * RLS, so every query is scoped explicitly.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { AdapterPayload } from "oidc-provider";
import { MemoryPayloadStore, type PayloadStore, type StoredPayload } from "./adapter.ts";
import type { Config } from "./config.ts";
import type { SealedSecret } from "./crypto/envelope.ts";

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

export interface IdentityConnectorRow {
  projectId: string;
  kind: "signed_handoff" | "oidc";
  connectUrl: string | null;
  handoffAlg: "HS256" | "ES256" | null;
  handoffJwksUrl: string | null;
  oidcIssuer: string | null;
  oidcClientId: string | null;
}

export type SecretKind = "handoff_hs256" | "oidc_client_secret" | "upstream_header";

export interface AuthStore {
  payloads: PayloadStore;
  /** Projects that can be connected to (not suspended or deleted). */
  findProject(slug: string): Promise<AuthProject | null>;
  /** Keeps the global oauth_clients list current for the console. */
  recordClient(sighting: ClientSighting): Promise<void>;

  getConnector(projectId: string): Promise<IdentityConnectorRow | null>;
  saveConnector(row: IdentityConnectorRow): Promise<void>;
  getSecret(projectId: string, kind: SecretKind, name?: string): Promise<SealedSecret | null>;
  putSecret(projectId: string, kind: SecretKind, name: string, sealed: SealedSecret, createdBy: string): Promise<void>;
  /** end_users row for (project, external subject); returns its id, which becomes the token `sub`. */
  upsertEndUser(projectId: string, externalSubject: string): Promise<string>;

  /** The console user behind a Supabase access token, or null. */
  consoleUser(accessToken: string): Promise<string | null>;
  isProjectMember(userId: string, projectId: string): Promise<boolean>;
  recordAdminEvent(projectId: string, actorUserId: string, action: string, detail?: Record<string, unknown>): Promise<void>;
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

// PostgREST sends bytea as "\\x…" hex text.
const toBytea = (b: Buffer) => `\\x${b.toString("hex")}`;
const fromBytea = (v: unknown) => Buffer.from(String(v).replace(/^\\x/, ""), "hex");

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

  async getConnector(projectId: string) {
    const { data, error } = await this.db
      .from("project_identity_connectors")
      .select("project_id, kind, connect_url, handoff_alg, handoff_jwks_url, oidc_issuer, oidc_client_id")
      .eq("project_id", projectId)
      .maybeSingle();
    if (error) throw error;
    return data
      ? {
          projectId: data.project_id as string,
          kind: data.kind as IdentityConnectorRow["kind"],
          connectUrl: data.connect_url as string | null,
          handoffAlg: data.handoff_alg as IdentityConnectorRow["handoffAlg"],
          handoffJwksUrl: data.handoff_jwks_url as string | null,
          oidcIssuer: data.oidc_issuer as string | null,
          oidcClientId: data.oidc_client_id as string | null,
        }
      : null;
  }

  async saveConnector(row: IdentityConnectorRow) {
    const { error } = await this.db.from("project_identity_connectors").upsert({
      project_id: row.projectId,
      kind: row.kind,
      connect_url: row.connectUrl,
      handoff_alg: row.handoffAlg,
      handoff_jwks_url: row.handoffJwksUrl,
      oidc_issuer: row.oidcIssuer,
      oidc_client_id: row.oidcClientId,
      updated_at: new Date().toISOString(),
    });
    if (error) throw error;
  }

  async getSecret(projectId: string, kind: SecretKind, name = "") {
    const { data, error } = await this.db
      .from("project_secrets")
      .select("key_version, nonce, ciphertext")
      .eq("project_id", projectId)
      .eq("kind", kind)
      .eq("name", name)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    return { keyVersion: data.key_version as number, nonce: fromBytea(data.nonce), ciphertext: fromBytea(data.ciphertext) };
  }

  async putSecret(projectId: string, kind: SecretKind, name: string, sealed: SealedSecret, createdBy: string) {
    const { error } = await this.db.from("project_secrets").upsert(
      {
        project_id: projectId,
        kind,
        name,
        key_version: sealed.keyVersion,
        nonce: toBytea(sealed.nonce),
        ciphertext: toBytea(sealed.ciphertext),
        created_by: createdBy,
        created_at: new Date().toISOString(),
      },
      { onConflict: "project_id,kind,name" },
    );
    if (error) throw error;
  }

  async upsertEndUser(projectId: string, externalSubject: string) {
    const { data, error } = await this.db
      .from("end_users")
      .upsert({ project_id: projectId, external_subject: externalSubject }, { onConflict: "project_id,external_subject" })
      .select("id")
      .single();
    if (error) throw error;
    return data.id as string;
  }

  async consoleUser(accessToken: string) {
    const { data, error } = await this.db.auth.getUser(accessToken);
    return error || !data.user ? null : data.user.id;
  }

  async isProjectMember(userId: string, projectId: string) {
    const { data: project, error } = await this.db
      .from("projects")
      .select("org_id")
      .eq("id", projectId)
      .neq("status", "deleted")
      .maybeSingle();
    if (error) throw error;
    if (!project) return false;
    const { data: member, error: memberError } = await this.db
      .from("organization_members")
      .select("user_id")
      .eq("org_id", project.org_id)
      .eq("user_id", userId)
      .maybeSingle();
    if (memberError) throw memberError;
    return !!member;
  }

  async recordAdminEvent(projectId: string, actorUserId: string, action: string, detail: Record<string, unknown> = {}) {
    const { data: project, error } = await this.db.from("projects").select("org_id").eq("id", projectId).single();
    if (error) throw error;
    const { error: insertError } = await this.db
      .from("admin_events")
      .insert({ org_id: project.org_id, project_id: projectId, actor_user_id: actorUserId, action, detail });
    if (insertError) throw insertError;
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
  readonly connectors = new Map<string, IdentityConnectorRow>();
  readonly secrets = new Map<string, SealedSecret & { createdBy: string }>();
  readonly endUsers = new Map<string, string>();
  readonly adminEvents: { projectId: string; actorUserId: string; action: string; detail: Record<string, unknown> }[] = [];
  /** access token → user id, and user id → project ids they belong to. */
  readonly consoleTokens = new Map<string, string>();
  readonly members = new Map<string, Set<string>>();
  private readonly projects: AuthProject[];

  constructor(projects: AuthProject[] = [{ id: "demo", slug: "demo", name: "Demo project" }]) {
    this.projects = projects;
  }
  async getConnector(projectId: string) {
    return this.connectors.get(projectId) ?? null;
  }
  async saveConnector(row: IdentityConnectorRow) {
    this.connectors.set(row.projectId, row);
  }
  async getSecret(projectId: string, kind: SecretKind, name = "") {
    return this.secrets.get(`${projectId}/${kind}/${name}`) ?? null;
  }
  async putSecret(projectId: string, kind: SecretKind, name: string, sealed: SealedSecret, createdBy: string) {
    this.secrets.set(`${projectId}/${kind}/${name}`, { ...sealed, createdBy });
  }
  async upsertEndUser(projectId: string, externalSubject: string) {
    const key = `${projectId}/${externalSubject}`;
    if (!this.endUsers.has(key)) this.endUsers.set(key, crypto.randomUUID());
    return this.endUsers.get(key)!;
  }
  async consoleUser(accessToken: string) {
    return this.consoleTokens.get(accessToken) ?? null;
  }
  async isProjectMember(userId: string, projectId: string) {
    return this.members.get(userId)?.has(projectId) ?? false;
  }
  async recordAdminEvent(projectId: string, actorUserId: string, action: string, detail: Record<string, unknown> = {}) {
    this.adminEvents.push({ projectId, actorUserId, action, detail });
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
