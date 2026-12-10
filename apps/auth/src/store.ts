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

/** An enabled tool as the consent screen shows it. */
export interface ConsentTool {
  id: string;
  name: string;
  description: string | null;
  access: "read" | "write";
}

export interface ConsentContext {
  /** projects.max_consent_days: the longest consent the business allows. */
  maxConsentDays: number;
  tools: ConsentTool[];
}

export interface GrantConsentInput {
  projectId: string;
  endUserId: string;
  /** OAuth client_id (oauth_clients.client_id). */
  clientId: string;
  oidcGrantId: string;
  requestedScopes: string[];
  toolIds: string[];
  days: number;
  policyVersion: string;
  locale: "en" | "fr";
}

export interface GrantConsentResult {
  consentId: string;
  expiresAt: number;
  scopes: string[];
  /** oidc-provider grants of the consents this one replaced; their tokens must be revoked. */
  supersededGrantIds: string[];
}

const CONSENT_ERRORS = [
  "project_unavailable",
  "consent_days_exceeded",
  "end_user_unavailable",
  "client_unknown",
  "tools_unavailable",
  "write_scope_missing",
] as const;
export type ConsentErrorCode = (typeof CONSENT_ERRORS)[number];

/** A consent the database refused (grant_consent raised one of CONSENT_ERRORS). */
export class ConsentError extends Error {
  readonly code: ConsentErrorCode;
  constructor(code: ConsentErrorCode) {
    super(code);
    this.code = code;
  }
}

export type RevokeActor = "user" | "business" | "client" | "system";

/** An active connection, as the end user and the console see it. */
export interface Connection {
  consentId: string;
  clientId: string;
  clientName: string | null;
  tools: string[];
  scopes: string[];
  createdAt: number;
  expiresAt: number;
}

/** A write call waiting for (or past) the end user's decision (PR-21, ADR-8). */
export interface PendingApproval {
  id: string;
  projectId: string;
  projectSlug: string;
  projectName: string;
  consentId: string;
  endUserId: string;
  toolName: string;
  toolDescription: string | null;
  clientName: string;
  status: "pending" | "approved" | "denied";
  expiresAt: number;
  used: boolean;
  /** The sealed arguments; null once decided or expired. */
  sealedArgs: SealedSecret | null;
}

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
  /** Deletes a project's secrets of one kind, except the named one (if given). */
  deleteSecrets(projectId: string, kind: SecretKind, keepName?: string): Promise<void>;
  /** projects.upstream_auth_mode (ADR-2). */
  setUpstreamAuthMode(projectId: string, mode: "assertion_bearer" | "assertion_header"): Promise<void>;
  /** Enabled tools and limits for the consent screen. */
  consentContext(projectId: string): Promise<ConsentContext>;
  /** Records an approved consent in one transaction (RPC grant_consent). Throws ConsentError. */
  grantConsent(input: GrantConsentInput): Promise<GrantConsentResult>;
  /** The active, unexpired consent behind an oidc-provider grant. */
  activeConsentForGrant(grantId: string): Promise<{ consentId: string; projectId: string } | null>;
  /**
   * D-4: marks an active consent revoked and records the event (RPC revoke_consent).
   * Returns its oidc-provider grant id ("" if it had none), or null when no active
   * consent matched (wrong project, wrong end user, already ended).
   */
  revokeConsent(projectId: string, consentId: string, actor: RevokeActor, endUserId?: string): Promise<string | null>;
  /** The same, found by grant (`/token/revocation`). Returns the consent id or null. */
  revokeConsentByGrant(grantId: string, actor: RevokeActor): Promise<string | null>;
  /** One end user's active, unexpired consents in a project. */
  listConnections(projectId: string, endUserId: string): Promise<Connection[]>;
  /** An approval with what the approval page shows (RPC approval_load), or null. */
  loadApproval(id: string): Promise<PendingApproval | null>;
  /**
   * The end user's decision (RPC approval_decide): only their own pending, unexpired
   * approval under an active consent. Wipes the sealed arguments. False when nothing matched.
   */
  decideApproval(id: string, endUserId: string, approve: boolean): Promise<boolean>;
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

  async deleteSecrets(projectId: string, kind: SecretKind, keepName?: string) {
    let q = this.db.from("project_secrets").delete().eq("project_id", projectId).eq("kind", kind);
    if (keepName !== undefined) q = q.neq("name", keepName);
    const { error } = await q;
    if (error) throw error;
  }

  async setUpstreamAuthMode(projectId: string, mode: "assertion_bearer" | "assertion_header") {
    const { error } = await this.db.from("projects").update({ upstream_auth_mode: mode }).eq("id", projectId);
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

  async consentContext(projectId: string) {
    const [{ data: project, error }, { data: tools, error: toolsError }] = await Promise.all([
      this.db.from("projects").select("max_consent_days").eq("id", projectId).single(),
      this.db.from("tools").select("id, name, description, access").eq("project_id", projectId).eq("enabled", true).order("name"),
    ]);
    if (error) throw error;
    if (toolsError) throw toolsError;
    return { maxConsentDays: project.max_consent_days as number, tools: (tools ?? []) as ConsentTool[] };
  }

  async grantConsent(input: GrantConsentInput) {
    const { data, error } = await this.db
      .rpc("grant_consent", {
        p_project_id: input.projectId,
        p_end_user_id: input.endUserId,
        p_client_id: input.clientId,
        p_oidc_grant_id: input.oidcGrantId,
        p_requested_scopes: input.requestedScopes,
        p_tool_ids: input.toolIds,
        p_days: input.days,
        p_policy_version: input.policyVersion,
        p_locale: input.locale,
      })
      .single();
    if (error) {
      const code = CONSENT_ERRORS.find((c) => c === error.message);
      throw code ? new ConsentError(code) : error;
    }
    const row = data as { consent_id: string; expires_at: string; scopes: string[]; superseded_grant_ids: string[] };
    return {
      consentId: row.consent_id,
      expiresAt: Date.parse(row.expires_at),
      scopes: row.scopes,
      supersededGrantIds: row.superseded_grant_ids ?? [],
    };
  }

  async revokeConsent(projectId: string, consentId: string, actor: RevokeActor, endUserId?: string) {
    const { data, error } = await this.db.rpc("revoke_consent", {
      p_project_id: projectId,
      p_consent_id: consentId,
      p_actor: actor,
      p_end_user_id: endUserId ?? null,
    });
    if (error) throw error;
    return (data as string | null) ?? null;
  }

  async revokeConsentByGrant(grantId: string, actor: RevokeActor) {
    const { data, error } = await this.db.rpc("revoke_consent_by_grant", { p_oidc_grant_id: grantId, p_actor: actor });
    if (error) throw error;
    return (data as string | null) ?? null;
  }

  async listConnections(projectId: string, endUserId: string) {
    const { data, error } = await this.db
      .from("consents")
      .select("id, scopes, created_at, expires_at, oauth_clients(client_id, client_name), consent_tools(tools(name))")
      .eq("project_id", projectId)
      .eq("end_user_id", endUserId)
      .eq("status", "active")
      .gt("expires_at", new Date().toISOString())
      .order("created_at", { ascending: false });
    if (error) throw error;
    type Row = {
      id: string;
      scopes: string[];
      created_at: string;
      expires_at: string;
      oauth_clients: { client_id: string; client_name: string | null } | null;
      consent_tools: { tools: { name: string } | null }[];
    };
    return ((data ?? []) as unknown as Row[]).map((r) => ({
      consentId: r.id,
      clientId: r.oauth_clients?.client_id ?? "",
      clientName: r.oauth_clients?.client_name ?? null,
      tools: r.consent_tools.flatMap((t) => (t.tools ? [t.tools.name] : [])).sort(),
      scopes: r.scopes,
      createdAt: Date.parse(r.created_at),
      expiresAt: Date.parse(r.expires_at),
    }));
  }

  async loadApproval(id: string) {
    const { data, error } = await this.db.rpc("approval_load", { p_id: id });
    if (error) throw error;
    const r = data as Record<string, unknown> | null;
    if (!r) return null;
    return {
      id: r.id as string,
      projectId: r.project_id as string,
      projectSlug: r.project_slug as string,
      projectName: r.project_name as string,
      consentId: r.consent_id as string,
      endUserId: r.end_user_id as string,
      toolName: r.tool_name as string,
      toolDescription: (r.tool_description as string | null) ?? null,
      clientName: r.client_name as string,
      status: r.status as PendingApproval["status"],
      expiresAt: Date.parse(r.expires_at as string),
      used: r.used === true,
      sealedArgs:
        r.args_ciphertext && r.args_nonce && r.args_key_version
          ? { keyVersion: r.args_key_version as number, nonce: fromBytea(r.args_nonce), ciphertext: fromBytea(r.args_ciphertext) }
          : null,
    };
  }

  async decideApproval(id: string, endUserId: string, approve: boolean) {
    const { data, error } = await this.db.rpc("approval_decide", { p_id: id, p_end_user_id: endUserId, p_approve: approve });
    if (error) throw error;
    return data === true;
  }

  async activeConsentForGrant(grantId: string) {
    const { data, error } = await this.db.rpc("active_consent_for_grant", { p_oidc_grant_id: grantId }).maybeSingle();
    if (error) throw error;
    const row = data as { consent_id: string; project_id: string } | null;
    return row ? { consentId: row.consent_id, projectId: row.project_id } : null;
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
  /** Enabled tools per project (with their security hash), and max_consent_days. */
  readonly tools = new Map<string, (ConsentTool & { securityHash: string })[]>();
  readonly maxConsentDays = new Map<string, number>();
  readonly consents: {
    id: string;
    projectId: string;
    endUserId: string;
    clientId: string;
    oidcGrantId: string;
    scopes: string[];
    status: "active" | "revoked" | "expired" | "superseded";
    expiresAt: number;
    locale: string;
    createdAt?: number;
    revokedBy?: RevokeActor;
  }[] = [];
  readonly consentTools: { consentId: string; toolId: string; securityHash: string }[] = [];
  readonly consentEvents: { consentId: string; event: string; detail: Record<string, unknown> }[] = [];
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
  readonly upstreamAuthModes = new Map<string, string>();
  async deleteSecrets(projectId: string, kind: SecretKind, keepName?: string) {
    for (const k of [...this.secrets.keys()]) {
      if (k.startsWith(`${projectId}/${kind}/`) && k !== `${projectId}/${kind}/${keepName}`) this.secrets.delete(k);
    }
  }
  async setUpstreamAuthMode(projectId: string, mode: "assertion_bearer" | "assertion_header") {
    this.upstreamAuthModes.set(projectId, mode);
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
  async consentContext(projectId: string) {
    return {
      maxConsentDays: this.maxConsentDays.get(projectId) ?? 365,
      tools: (this.tools.get(projectId) ?? []).map(({ securityHash: _h, ...t }) => t),
    };
  }
  /** Mirrors the grant_consent() RPC, including its checks. */
  async grantConsent(input: GrantConsentInput) {
    if (!this.projects.some((p) => p.id === input.projectId)) throw new ConsentError("project_unavailable");
    if (input.days < 1 || input.days > (this.maxConsentDays.get(input.projectId) ?? 365)) throw new ConsentError("consent_days_exceeded");
    if (![...this.endUsers].some(([k, id]) => id === input.endUserId && k.startsWith(`${input.projectId}/`))) {
      throw new ConsentError("end_user_unavailable");
    }
    if (!this.clients.has(input.clientId)) throw new ConsentError("client_unknown");
    const wanted = new Set(input.toolIds);
    const tools = (this.tools.get(input.projectId) ?? []).filter((t) => wanted.has(t.id));
    if (!wanted.size || tools.length !== wanted.size) throw new ConsentError("tools_unavailable");
    const hasWrite = tools.some((t) => t.access === "write");
    if (hasWrite && !input.requestedScopes.includes("tools.write")) throw new ConsentError("write_scope_missing");
    const scopes = hasWrite ? ["tools.read", "tools.write"] : ["tools.read"];
    const supersededGrantIds: string[] = [];
    for (const c of this.consents) {
      if (c.endUserId === input.endUserId && c.clientId === input.clientId && c.status === "active") {
        c.status = "superseded";
        supersededGrantIds.push(c.oidcGrantId);
        this.consentEvents.push({ consentId: c.id, event: "superseded", detail: {} });
      }
    }
    const consentId = crypto.randomUUID();
    const expiresAt = Date.now() + input.days * 24 * 60 * 60 * 1000;
    this.consents.push({
      id: consentId,
      projectId: input.projectId,
      endUserId: input.endUserId,
      clientId: input.clientId,
      oidcGrantId: input.oidcGrantId,
      scopes,
      status: "active",
      expiresAt,
      locale: input.locale,
      createdAt: Date.now(),
    });
    for (const t of tools) this.consentTools.push({ consentId, toolId: t.id, securityHash: t.securityHash });
    this.consentEvents.push({ consentId, event: "granted", detail: { tools: tools.length, days: input.days, scopes } });
    return { consentId, expiresAt, scopes, supersededGrantIds };
  }
  async revokeConsent(projectId: string, consentId: string, actor: RevokeActor, endUserId?: string) {
    const c = this.consents.find(
      (x) => x.id === consentId && x.projectId === projectId && x.status === "active" && (!endUserId || x.endUserId === endUserId),
    );
    if (!c) return null;
    c.status = "revoked";
    c.revokedBy = actor;
    this.consentEvents.push({ consentId, event: "revoked", detail: { actor } });
    return c.oidcGrantId;
  }
  async revokeConsentByGrant(grantId: string, actor: RevokeActor) {
    const c = this.consents.find((x) => x.oidcGrantId === grantId && x.status === "active");
    if (!c) return null;
    await this.revokeConsent(c.projectId, c.id, actor);
    return c.id;
  }
  async listConnections(projectId: string, endUserId: string) {
    const names = new Map([...this.tools.values()].flat().map((t) => [t.id, t.name]));
    return this.consents
      .filter((c) => c.projectId === projectId && c.endUserId === endUserId && c.status === "active" && c.expiresAt > Date.now())
      .map((c) => ({
        consentId: c.id,
        clientId: c.clientId,
        clientName: this.clients.get(c.clientId)?.clientName ?? null,
        tools: this.consentTools.filter((t) => t.consentId === c.id).map((t) => names.get(t.toolId) ?? t.toolId).sort(),
        scopes: c.scopes,
        createdAt: c.createdAt ?? 0,
        expiresAt: c.expiresAt,
      }));
  }
  readonly approvals = new Map<string, PendingApproval>();
  async loadApproval(id: string) {
    const a = this.approvals.get(id);
    return a ? { ...a } : null;
  }
  async decideApproval(id: string, endUserId: string, approve: boolean) {
    const a = this.approvals.get(id);
    const consent = a && this.consents.find((c) => c.id === a.consentId);
    if (!a || a.endUserId !== endUserId || a.status !== "pending" || a.expiresAt <= Date.now()) return false;
    if (!consent || consent.status !== "active" || consent.expiresAt <= Date.now()) return false;
    a.status = approve ? "approved" : "denied";
    a.sealedArgs = null;
    return true;
  }
  async activeConsentForGrant(grantId: string) {
    const c = this.consents.find((x) => x.oidcGrantId === grantId && x.status === "active" && x.expiresAt > Date.now());
    return c ? { consentId: c.id, projectId: c.projectId } : null;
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
